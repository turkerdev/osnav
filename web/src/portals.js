// Web-only cross-map cave portals (never stored in .osnav or Go graph data).
// Jinsi Cave 1F-4F + Donwhang Cavern entrance/exit transitions from normal PK2
// TeleportData/TeleportLink; cave trigger points use BMS NavMeshObj event zones
// (gate_jinsi_*) where present. The world-side Jinsi portal is anchored at the
// accessible bridge approach in the Jangan world component.
export const CROSS_MAP_PORTALS = [
  {
    id: "GATE_DUNGEON_DH_OUT",
    label: "Exit to World",
    from: { map: "cave:dunhwang_cv", x: 101.1, y: -86.2, z: 0.0 },
    to:   { map: "world", x: 23413.4, y: 13623.4, z: 45.2 },
  },
  {
    id: "GATE_DUNGEON_DH_IN",
    label: "Enter Donwhang Stone Cave",
    from: { map: "world", x: 23413.4, y: 13623.4, z: 45.2 },
    to:   { map: "cave:dunhwang_cv", x: 101.1, y: -86.2, z: 0.0 },
  },
  {
    id: "GATE_JINSI_OUT",
    label: "Enter Jinsi Cave 1F",
    from: { map: "world", x: 28165.0, y: 12825.8, z: 11.1 },
    to:   { map: "cave:jinsi_floor01", x: -0.1, y: -320.0, z: -1.1 },
  },
  {
    id: "GATE_JINSI_IN",
    label: "Exit to World",
    from: { map: "cave:jinsi_floor01", x: 0.2, y: -342.0, z: 5.5 },
    to:   { map: "world", x: 28165.0, y: 12825.8, z: 11.1 },
  },
  {
    id: "GATE_JINSI_01x01_12",
    label: "Jinsi Cave 1F → Jinsi Cave 2F",
    from: { map: "cave:jinsi_floor01", x: 0.2, y: 659.7, z: 22.4 },
    to:   { map: "cave:jinsi_floor02", x: -1367.4, y: 559.6, z: 0.0 },
  },
  {
    id: "GATE_JINSI_02x01_09",
    label: "Jinsi Cave 2F → Jinsi Cave 1F",
    from: { map: "cave:jinsi_floor02", x: -1379.2, y: 559.6, z: -0.0 },
    to:   { map: "cave:jinsi_floor01", x: 0.2, y: 649.5, z: 22.3 },
  },
  {
    id: "GATE_JINSI_02x16_03",
    label: "Jinsi Cave 2F → Jinsi Cave 3F",
    from: { map: "cave:jinsi_floor02", x: 1982.1, y: -581.6, z: -0.0 },
    to:   { map: "cave:jinsi_floor03", x: 35.2, y: 7.8, z: 7.2 },
  },
  {
    id: "GATE_JINSI_03x01",
    label: "Jinsi Cave 3F → Jinsi Cave 2F",
    from: { map: "cave:jinsi_floor03", x: 28.7, y: 20.1, z: 7.3 },
    to:   { map: "cave:jinsi_floor02", x: 1970.7, y: -581.4, z: 0.0 },
  },
  {
    id: "GATE_JINSI_03x02",
    label: "Jinsi Cave 3F → Jinsi Cave 4F",
    from: { map: "cave:jinsi_floor03", x: 1941.2, y: 1566.8, z: 55.0 },
    to:   { map: "cave:jinsi_floor04", x: 1826.7, y: 1434.0, z: -9.8 },
  },
  {
    id: "GATE_JINSI_03x03",
    label: "Jinsi Cave 3F → Jinsi Cave 4F",
    from: { map: "cave:jinsi_floor03", x: 1572.1, y: -1922.0, z: 55.0 },
    to:   { map: "cave:jinsi_floor04", x: 1546.3, y: -1978.0, z: -12.6 },
  },
  {
    id: "GATE_JINSI_03x04",
    label: "Jinsi Cave 3F → Jinsi Cave 4F",
    from: { map: "cave:jinsi_floor03", x: -1936.7, y: -1603.6, z: 58.4 },
    to:   { map: "cave:jinsi_floor04", x: -1785.0, y: -1432.9, z: -12.6 },
  },
  {
    id: "GATE_JINSI_03x05",
    label: "Jinsi Cave 3F → Jinsi Cave 4F",
    from: { map: "cave:jinsi_floor03", x: -1557.5, y: 2005.3, z: 55.0 },
    to:   { map: "cave:jinsi_floor04", x: -1504.3, y: 1978.9, z: -9.8 },
  },
  {
    id: "GATE_JINSI_04x02",
    label: "Jinsi Cave 4F → Jinsi Cave 3F",
    from: { map: "cave:jinsi_floor04", x: 1860.8, y: 1435.2, z: -7.9 },
    to:   { map: "cave:jinsi_floor03", x: 1914.0, y: 1578.4, z: 54.9 },
  },
  {
    id: "GATE_JINSI_04x03",
    label: "Jinsi Cave 4F → Jinsi Cave 3F",
    from: { map: "cave:jinsi_floor04", x: 1547.6, y: -2012.0, z: -10.7 },
    to:   { map: "cave:jinsi_floor03", x: 1585.5, y: -1895.2, z: 54.9 },
  },
  {
    id: "GATE_JINSI_04x04",
    label: "Jinsi Cave 4F → Jinsi Cave 3F",
    from: { map: "cave:jinsi_floor04", x: -1818.8, y: -1434.4, z: -10.7 },
    to:   { map: "cave:jinsi_floor03", x: -1911.0, y: -1617.0, z: 58.4 },
  },
  {
    id: "GATE_JINSI_04x05",
    label: "Jinsi Cave 4F → Jinsi Cave 3F",
    from: { map: "cave:jinsi_floor04", x: -1505.7, y: 2012.9, z: -7.8 },
    to:   { map: "cave:jinsi_floor03", x: -1571.1, y: 1979.4, z: 54.9 },
  },
];
