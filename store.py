"""Reads documents, splits them into passages and finds the relevant ones."""
import hashlib
import io
import re
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np

import llm

TYPES = {".txt", ".md", ".pdf", ".docx"}
PASSAGE = 800  # characters: small enough that a slow CPU can read several


class DocumentError(Exception):
    """A document that can't be used, worded for the user."""


def read_pages(name, data):
    """Returns [(page number or None, text)]."""
    kind = Path(name).suffix.lower()
    if kind not in TYPES:
        raise DocumentError(f"{name}: only PDF, Word (.docx), .txt and .md files work.")
    try:
        if kind == ".pdf":
            from pypdf import PdfReader
            pages = [(i, p.extract_text() or "") for i, p in enumerate(PdfReader(io.BytesIO(data)).pages, 1)]
        elif kind == ".docx":
            from docx import Document
            from docx.table import Table
            parts = []
            for item in Document(io.BytesIO(data)).iter_inner_content():
                if isinstance(item, Table):
                    parts += [" | ".join(c.text.strip() for c in row.cells) for row in item.rows]
                else:
                    parts.append(item.text)
            pages = [(None, "\n\n".join(parts))]
        else:
            try:
                text = data.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = data.decode("cp1252", errors="replace")
            pages = [(None, text)]
    except Exception as e:
        raise DocumentError(f"{name}: couldn't be read. It may be damaged or password protected.") from e
    if not any(t.strip() for _, t in pages):
        raise DocumentError(f"{name}: no text found. Scanned pages aren't supported yet.")
    return pages


def split(text):
    """Groups paragraphs into passages, keeping the heading they belong to."""
    pieces = []
    for para in re.split(r"\n\s*\n", text.replace("\r\n", "\n")):
        para = re.sub(r"[ \t]+", " ", para).strip()
        while len(para) > PASSAGE:  # a very long paragraph: cut at a sentence end or a space
            cut = max(para.rfind(". ", 200, PASSAGE) + 1, para.rfind("\n", 200, PASSAGE))
            if cut <= 0:
                cut = para.rfind(" ", 200, PASSAGE)
            if cut <= 0:
                cut = PASSAGE
            pieces.append(para[:cut].strip())
            para = para[cut:].strip()
        if para:
            pieces.append(para)
    out, current, heading = [], "", ""
    for p in pieces:
        is_heading = p.startswith("#") and "\n" not in p
        if current and (is_heading or len(current) + len(p) > PASSAGE):
            if current != heading:
                out.append(current)
            current = "" if is_heading else heading
        if is_heading:
            heading = p
        current = f"{current}\n{p}".strip()
    if current and (current != heading or not out):
        out.append(current)
    return out


class Store:
    def __init__(self, path):
        self.path = str(path)
        with closing(self._db()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY, name TEXT UNIQUE, hash TEXT);
                CREATE TABLE IF NOT EXISTS passages(id INTEGER PRIMARY KEY, doc INTEGER, page INTEGER,
                                                    text TEXT, vector BLOB);
                CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(text, tokenize='porter unicode61');""")
        self._load()

    def _db(self):
        return sqlite3.connect(self.path, timeout=30)

    def _load(self):
        with closing(self._db()) as db:
            rows = db.execute("SELECT id, vector FROM passages ORDER BY id").fetchall()
        ids = [r[0] for r in rows]
        vectors = np.array([np.frombuffer(r[1], np.float32) for r in rows]) if rows else np.zeros((0, 1))
        self.index = (ids, vectors)  # replaced in one step, so a search never sees half an update

    def documents(self):
        with closing(self._db()) as db:
            return [{"id": i, "name": n, "passages": c} for i, n, c in db.execute(
                "SELECT d.id, d.name, COUNT(p.id) FROM docs d LEFT JOIN passages p ON p.doc = d.id "
                "GROUP BY d.id ORDER BY d.name")]

    def add(self, name, data, progress=lambda done, total: None):
        """Adds or updates a document. Returns False if this exact version is already there."""
        name = Path(name.replace("\\", "/")).name
        digest = hashlib.sha256(data).hexdigest()
        with closing(self._db()) as db:
            old = db.execute("SELECT id, hash FROM docs WHERE name = ?", (name,)).fetchone()
        if old and old[1] == digest:
            return False
        passages = [(page, t) for page, text in read_pages(name, data) for t in split(text)]
        vectors = []
        for i in range(0, len(passages), 16):
            vectors += llm.embed([f"title: {name} | text: {t}" for _, t in passages[i:i + 16]])
            progress(len(vectors), len(passages))
        with closing(self._db()) as db, db:  # one transaction: all of it is saved, or none
            if old:
                self._delete(db, old[0])
            doc = db.execute("INSERT INTO docs(name, hash) VALUES(?, ?)", (name, digest)).lastrowid
            for (page, text), v in zip(passages, vectors, strict=True):
                v = np.array(v, np.float32)
                pid = db.execute("INSERT INTO passages(doc, page, text, vector) VALUES(?, ?, ?, ?)",
                                 (doc, page, text, (v / np.linalg.norm(v)).tobytes())).lastrowid
                db.execute("INSERT INTO words(rowid, text) VALUES(?, ?)", (pid, text))
        self._load()
        return True

    @staticmethod
    def _delete(db, doc):
        db.execute("DELETE FROM words WHERE rowid IN (SELECT id FROM passages WHERE doc = ?)", (doc,))
        db.execute("DELETE FROM passages WHERE doc = ?", (doc,))
        db.execute("DELETE FROM docs WHERE id = ?", (doc,))

    def remove(self, doc):
        with closing(self._db()) as db, db:
            self._delete(db, doc)
        self._load()

    def search(self, query, limit=5):
        """Combines search by meaning with search by exact words."""
        ids, vectors = self.index
        if not ids or not query.strip():
            return []
        q = np.array(llm.embed([f"task: search result | query: {query}"])[0], np.float32)
        scores = vectors @ (q / np.linalg.norm(q))
        similarity = dict(zip(ids, scores.tolist()))
        by_meaning = [ids[i] for i in np.argsort(-scores)[:20]]
        terms = " OR ".join(f'"{w}"' for w in re.findall(r"\w+", query))
        with closing(self._db()) as db:
            by_words = [r[0] for r in db.execute(
                "SELECT rowid FROM words WHERE words MATCH ? ORDER BY rank LIMIT 20", (terms,))] if terms else []
            rank = {}  # reciprocal rank fusion: reward passages near the top of either list
            for found in (by_meaning, by_words):
                for place, pid in enumerate(found):
                    rank[pid] = rank.get(pid, 0) + 1 / (60 + place)
            best = sorted((p for p in rank if p in similarity), key=rank.get, reverse=True)[:limit]
            out = []
            for pid in best:
                row = db.execute("SELECT d.name, p.page, p.text FROM passages p JOIN docs d ON d.id = p.doc "
                                 "WHERE p.id = ?", (pid,)).fetchone()
                if row:
                    out.append({"id": pid, "title": row[0], "page": row[1], "text": row[2],
                                "score": similarity[pid], "url": None})
        return out
