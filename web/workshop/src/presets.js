// Starter designs. Positions are millimetres, rotations are degrees, spin is turns per minute.
const P = (type, name, dims, pos, extra = {}) => ({ type, name, dims, pos, ...extra });

function core() {
  const parts = [
    P('cylinder', 'Back plate', { dia: 124, h: 4 }, [0, 2, 0], { explode: [0, -30, 0] }),
    P('tube', 'Housing', { dia: 124, bore: 104, h: 16 }, [0, 12, 0], { explode: [0, 0, 0] }),
    P('tube', 'Inner race', { dia: 62, bore: 48, h: 18 }, [0, 13, 0], { explode: [0, 55, 0], spin: 12 }),
    P('sphere', 'Core', { dia: 34 }, [0, 21, 0], { explode: [0, 95, 0] }),
    P('ring', 'Front ring', { dia: 116, thick: 5 }, [0, 22.5, 0], { explode: [0, 125, 0] }),
  ];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    parts.push(P('box', `Coil ${i + 1}`, { w: 15, h: 12, d: 13 }, [+(41 * Math.cos(a)).toFixed(2), 13, +(41 * Math.sin(a)).toFixed(2)],
      { rot: [0, -i * 36, 0], explode: [70 * Math.cos(a), 12, 70 * Math.sin(a)] }));
  }
  return { name: 'Power core', parts };
}

function drone() {
  const parts = [
    P('box', 'Body', { w: 54, h: 14, d: 74 }, [0, 34, 0]),
    P('box', 'Battery', { w: 32, h: 14, d: 56 }, [0, 48, 0], { explode: [0, 48, 0] }),
    P('sphere', 'Camera', { dia: 18 }, [0, 28, 40], { explode: [0, -10, 45] }),
    P('box', 'Arm A', { w: 210, h: 6, d: 12 }, [0, 34, 0], { rot: [0, 45, 0], explode: [0, -24, 0] }),
    P('box', 'Arm B', { w: 210, h: 6, d: 12 }, [0, 34, 0], { rot: [0, -45, 0], explode: [0, -44, 0] }),
  ];
  [[1, 1], [1, -1], [-1, -1], [-1, 1]].forEach(([x, z], i) => {
    const px = x * 70, pz = z * 70, n = i + 1;
    parts.push(P('cylinder', `Motor ${n}`, { dia: 20, h: 18 }, [px, 44, pz], { explode: [x * 22, 20, z * 22] }));
    parts.push(P('box', `Propeller ${n}`, { w: 74, h: 1.6, d: 8 }, [px, 55, pz], { spin: i % 2 ? -90 : 90, explode: [x * 22, 58, z * 22] }));
    parts.push(P('tube', `Guard ${n}`, { dia: 86, bore: 82, h: 8 }, [px, 52, pz], { explode: [x * 60, 32, z * 60] }));
    parts.push(P('cylinder', `Foot ${n}`, { dia: 7, h: 30 }, [x * 22, 15, z * 28], { explode: [x * 14, -4, z * 14] }));
  });
  return { name: 'Drone', parts };
}

function gearbox() {
  // Tooth size 2, so the centres sit (12+24) and (24+18) mm apart and the teeth really mesh.
  const y = 14, x1 = -36, x2 = 0, x3 = 42, rpm = 24;
  const parts = [
    P('plate', 'Bottom plate', { w: 150, d: 76, h: 5, hole: 6 }, [6, 2.5, 0], { explode: [0, 0, 0] }),
    P('gear', 'Drive gear, 12 teeth', { teeth: 12, module: 2, h: 9, bore: 6 }, [x1, y, 0], { spin: rpm, explode: [-18, 34, 0] }),
    P('gear', 'Idler gear, 24 teeth', { teeth: 24, module: 2, h: 9, bore: 8 }, [x2, y, 0], { spin: (-rpm * 12) / 24, rot: [0, 180 / 24, 0], explode: [0, 46, 0] }),
    P('gear', 'Output gear, 18 teeth', { teeth: 18, module: 2, h: 9, bore: 6 }, [x3, y, 0], { spin: (rpm * 12) / 18, explode: [20, 34, 0] }),
    P('cylinder', 'Drive shaft', { dia: 5.6, h: 46 }, [x1, 23, 0], { spin: rpm, explode: [-18, 78, 0] }),
    P('cylinder', 'Idler pin', { dia: 7.6, h: 22 }, [x2, 14, 0], { explode: [0, 78, 0] }),
    P('cylinder', 'Output shaft', { dia: 5.6, h: 46 }, [x3, 23, 0], { spin: (rpm * 12) / 18, explode: [20, 78, 0] }),
    P('plate', 'Top plate', { w: 150, d: 76, h: 3, hole: 6 }, [6, 24.5, 0], { explode: [0, 128, 0] }),
  ];
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, z], i) =>
    parts.push(P('tube', `Spacer ${i + 1}`, { dia: 10, bore: 6, h: 18 }, [6 + x * 69, 14, z * 32], { explode: [x * 14, 24, z * 14] })));
  return { name: 'Gearbox', parts };
}

function arm() {
  return { name: 'Robot arm', parts: [
    P('plate', 'Foot', { w: 90, d: 90, h: 6, hole: 6 }, [0, 3, 0], { explode: [0, 0, 0] }),
    P('cylinder', 'Turntable', { dia: 60, h: 14 }, [0, 13, 0], { explode: [0, 18, 0] }),
    P('box', 'Shoulder', { w: 26, h: 34, d: 34 }, [0, 37, 0], { explode: [0, 38, 0] }),
    P('cylinder', 'Shoulder joint', { dia: 26, h: 44 }, [0, 52, 0], { rot: [90, 0, 0], explode: [0, 38, 62] }),
    P('box', 'Upper arm', { w: 16, h: 92, d: 18 }, [20, 90, 0], { rot: [0, 0, -28], explode: [12, 62, 0] }),
    P('cylinder', 'Elbow joint', { dia: 22, h: 36 }, [41, 130, 0], { rot: [90, 0, 0], explode: [24, 82, 58] }),
    P('box', 'Forearm', { w: 78, h: 14, d: 14 }, [78, 122, 0], { rot: [0, 0, -14], explode: [62, 82, 0] }),
    P('hex', 'Wrist', { across: 20, bore: 0, h: 12 }, [118, 112, 0], { rot: [0, 0, 76], explode: [92, 76, 0], spin: 10 }),
    P('box', 'Finger A', { w: 30, h: 5, d: 8 }, [137, 113, 8], { rot: [0, 0, -14], explode: [122, 78, 14] }),
    P('box', 'Finger B', { w: 30, h: 5, d: 8 }, [137, 113, -8], { rot: [0, 0, -14], explode: [122, 78, -14] }),
  ] };
}

export const PRESETS = { core, drone, gearbox, arm };
export const PRESET_NAMES = { core: 'Power core', drone: 'Drone', gearbox: 'Gearbox', arm: 'Robot arm' };
