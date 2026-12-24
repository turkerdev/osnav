// Web-only city teleport + ferry simulation data. Extracted from the normal PK2
// reference tables (TeleportData.txt + TeleportLink.txt):
//  - city gates: GATE_CH, GATE_WC, GATE_KT, GATE_CA, GATE_EU, GATE_SD1,
//    GATE_SD2, GATE_AR
//  - ferries: GATE_NPC_CH_FERRY*, GATE_NPC_WC_FERRY*, GATE_NPC_KT_FERRY*,
//    GATE_NPC_AM_FERRY*, GATE_NPC_EU_FERRY2, GATE_NPC_SD_M_AREA_FERRY
//  - airships (treated as ferries here): GATE_NPC_KT_FLYSHIP1/2,
//    GATE_NPC_RM_FLYSHIP1/2/3, GATE_NPC_CA_FLYSHIP, GATE_NPC_AM_FLYSHIP
//
// Region ids encode sector coordinates: sx = region & 0xff, sy = region >> 8.
// In-game world metres = ((sx - 135) * 192 + offsetX / 10,
//                        (sy - 92) * 192 + offsetY / 10).
// The preview frame subtracts the world dataset origin (-20928, -10944), so
// frameX = worldX + 20928 and frameY = worldY + 10944.
// This overlay is intentionally NOT part of OSNAV01 or any Go graph data.

export const TELEPORT_CITIES = [
  { id: "jangan", name: "Jangan", kind: "teleport", region: 25000, offsetX: 969, offsetY: 1369, offsetZ: 0, x: 27360.9, y: 12040.9, z: 0.0 },
  { id: "donwhang", name: "Donwhang", kind: "teleport", region: 26265, offsetX: 957, offsetY: 1508, offsetZ: -80, x: 24479.7, y: 13014.8, z: -8.0 },
  { id: "hotan", name: "Hotan", kind: "teleport", region: 23687, offsetX: 1138, offsetY: 153, offsetZ: 250, x: 21041.8, y: 10959.3, z: 25.0 },
  { id: "samarkand", name: "Samarkand", kind: "teleport", region: 27244, offsetX: 270, offsetY: 1421, offsetZ: 180, x: 15771.0, y: 13774.1, z: 18.0 },
  { id: "constantinople", name: "Constantinople", kind: "teleport", region: 26959, offsetX: 950, offsetY: 1070, offsetZ: 84, x: 10271.0, y: 13547.0, z: 8.4 },
  { id: "alexandria_south", name: "Alexandria (South)", kind: "teleport", region: 23088, offsetX: 663, offsetY: 526, offsetZ: 863, x: 4290.3, y: 10612.6, z: 86.3 },
  { id: "alexandria_north", name: "Alexandria (North)", kind: "teleport", region: 23603, offsetX: 111, offsetY: 524, offsetZ: 1537, x: 4811.1, y: 10996.4, z: 153.7 },
  { id: "baghdad", name: "Baghdad", kind: "teleport", region: 22618, offsetX: 1075, offsetY: 323, offsetZ: -236, x: 12395.5, y: 10208.3, z: -23.6 },
  // Egypt / Alexandria-map local teleport gates (Delta region pairs).
  { id: "abundance_ground", name: "Abundance Ground", kind: "teleport", region: 23608, offsetX: 171, offsetY: 828, offsetZ: 1179, x: 5777.1, y: 11026.8, z: 117.9 }, // GATE_DELTA_GATE_E
  { id: "storm_desert", name: "Storm and Cloud Desert", kind: "teleport", region: 21569, offsetX: 1206, offsetY: 1822, offsetZ: 218, x: 7608.6, y: 9590.2, z: 21.8 }, // GATE_STORMDESERT_GATE
  { id: "forbidden_plain", name: "Forbidden Plain", kind: "teleport", region: 21812, offsetX: 1151, offsetY: 1636, offsetZ: 613, x: 5107.1, y: 9763.6, z: 61.3 }, // GATE_DELTA_GATE_W
  { id: "kings_valley", name: "Kings Valley", kind: "teleport", region: 19001, offsetX: 910, offsetY: 1793, offsetZ: 221, x: 6043.0, y: 7667.3, z: 22.1 }, // GATE_KINGSVALLEY_GATE
];

// Undirected city-gate teleport links from the same normal PK2 teleport tables.
export const TELEPORT_LINKS = [
  ["jangan", "donwhang"],
  ["jangan", "alexandria_south"],
  ["jangan", "alexandria_north"],
  ["donwhang", "hotan"],
  ["hotan", "samarkand"],
  ["hotan", "alexandria_south"],
  ["hotan", "alexandria_north"],
  ["hotan", "baghdad"],
  ["samarkand", "constantinople"],
  ["alexandria_south", "alexandria_north"],
  ["alexandria_south", "baghdad"],
  ["alexandria_north", "baghdad"],
  ["abundance_ground", "storm_desert"],
  ["forbidden_plain", "kings_valley"],
];

// Normal PK2 ferry/boat ticket sellers and harbor managers. Names are short
// labels for the preview; original game roles are in the comments.
export const FERRY_STOPS = [
  { id: "ferry_doji", name: "Doji Ferry", kind: "ferry", region: 24993, offsetX: 560, offsetY: 1460, offsetZ: 140, x: 25976.0, y: 12050.0, z: 14.0 }, // Ferry Ticket Seller Doji
  { id: "ferry_tayun", name: "Tayun Ferry", kind: "ferry", region: 25761, offsetX: 636, offsetY: 1482, offsetZ: 160, x: 25983.6, y: 12628.2, z: 16.0 }, // Ferry Ticket Seller Tayun
  { id: "ferry_chau", name: "Chau Ferry", kind: "ferry", region: 24734, offsetX: 523, offsetY: 1267, offsetZ: 140, x: 25396.3, y: 11838.7, z: 14.0 }, // Ferry Ticket Seller Chau
  { id: "ferry_hageuk", name: "Hageuk Ferry", kind: "ferry", region: 25244, offsetX: 1025, offsetY: 601, offsetZ: 160, x: 25062.5, y: 12156.1, z: 16.0 }, // Ferry Ticket Seller Hageuk
  { id: "ferry_rahan", name: "Rahan Boat", kind: "ferry", region: 23436, offsetX: 904, offsetY: 1412, offsetZ: -23, x: 21978.4, y: 10893.2, z: -2.3 }, // Boat Ticket Seller Rahan
  { id: "ferry_salmai", name: "Salmai Boat", kind: "ferry", region: 23439, offsetX: 583, offsetY: 1858, offsetZ: -22, x: 22522.3, y: 10937.8, z: -2.2 }, // Boat Ticket Seller Salmai
  { id: "ferry_asimo", name: "Asimo Boat", kind: "ferry", region: 23180, offsetX: 1413, offsetY: 769, offsetZ: -37, x: 22029.3, y: 10636.9, z: -3.7 }, // Boat Ticket Seller Asimo
  { id: "ferry_asa", name: "Asa Boat", kind: "ferry", region: 23183, offsetX: 464, offsetY: 879, offsetZ: -57, x: 22510.4, y: 10647.9, z: -5.7 }, // Boat Ticket Seller Asa
  { id: "ferry_morgun", name: "Pirate Morgun", kind: "ferry", region: 26457, offsetX: 1254, offsetY: 1114, offsetZ: -9, x: 12221.4, y: 13167.4, z: -0.9 }, // Pirate Morgun
  { id: "ferry_blackbeard", name: "Pirate Blackbeard", kind: "ferry", region: 25945, offsetX: 1246, offsetY: 1210, offsetZ: -5, x: 12220.6, y: 12793.0, z: -0.5 }, // Priate Blackbeard (PK2 spelling)
  { id: "ferry_gale", name: "Harbor Gale", kind: "ferry", region: 25163, offsetX: 734, offsetY: 168, offsetZ: -184, x: 9481.4, y: 12112.8, z: -18.4 }, // Harbor Manager Gale
  { id: "ferry_marwa", name: "Harbor Marwa", kind: "ferry", region: 23856, offsetX: 1525, offsetY: 1688, offsetZ: 585, x: 4376.5, y: 11304.8, z: 58.5 }, // Harbor Manager Marwa
  // Airship / flyship routes (also treated as ferries in the web simulation),
  // including Hotan North/South air docks <-> Roc Mountain docks.
  { id: "ferry_hotan_north", name: "Hotan North Air Dock", kind: "ferry", region: 23929, offsetX: 862, offsetY: 1623, offsetZ: 2105, x: 18326.2, y: 11298.3, z: 210.5 }, // Airship Ticket Seller Dawari (GATE_NPC_KT_FLYSHIP1)
  { id: "ferry_hotan_south", name: "Hotan South Air Dock", kind: "ferry", region: 22137, offsetX: 1168, offsetY: 824, offsetZ: 2030, x: 18356.8, y: 9874.4, z: 203.0 }, // Airship Ticket Seller Poy (GATE_NPC_KT_FLYSHIP2)
  { id: "ferry_roc_ne", name: "Roc NE Air Dock", kind: "ferry", region: 24438, offsetX: 888, offsetY: 538, offsetZ: 2523, x: 17752.8, y: 11573.8, z: 252.3 }, // Aircraft Ticket Seller Ajati (GATE_NPC_RM_FLYSHIP1)
  { id: "ferry_roc_se", name: "Roc SE Air Dock", kind: "ferry", region: 22390, offsetX: 909, offsetY: 267, offsetZ: 2516, x: 17754.9, y: 10010.7, z: 251.6 }, // Aircraft Ticket Seller Sayun (GATE_NPC_RM_FLYSHIP2)
  { id: "ferry_roc_nw", name: "Roc NW Air Dock", kind: "ferry", region: 24424, offsetX: 1902, offsetY: 657, offsetZ: 3854, x: 15166.2, y: 11585.7, z: 385.4 }, // Aircraft Ticket Seller Sangnia (GATE_NPC_RM_FLYSHIP3)
  { id: "ferry_central_asia", name: "Central Asia Air Dock", kind: "ferry", region: 25975, offsetX: 1367, offsetY: 1626, offsetZ: 296, x: 17992.7, y: 12834.6, z: 29.6 }, // Aircraft Ticket Seller Saena (GATE_NPC_CA_FLYSHIP)
  { id: "ferry_asia_minor", name: "Asia Minor Air Dock", kind: "ferry", region: 24934, offsetX: 1279, offsetY: 92, offsetZ: 587, x: 14719.9, y: 11913.2, z: 58.7 }, // Aircraft Ticket Seller Shard (GATE_NPC_AM_FLYSHIP)
];

export const FERRY_LINKS = [
  ["ferry_doji", "ferry_tayun"],
  ["ferry_chau", "ferry_hageuk"],
  ["ferry_rahan", "ferry_salmai"],
  ["ferry_asimo", "ferry_asa"],
  ["ferry_morgun", "ferry_gale"],
  ["ferry_morgun", "ferry_marwa"],
  ["ferry_blackbeard", "ferry_gale"],
  ["ferry_blackbeard", "ferry_marwa"],
  ["ferry_gale", "ferry_marwa"],
  // Hotan / Karakoram <-> Roc Mountain and Central Asia / Asia Minor air docks.
  ["ferry_hotan_north", "ferry_roc_ne"],
  ["ferry_hotan_north", "ferry_roc_se"],
  ["ferry_hotan_north", "ferry_central_asia"],
  ["ferry_hotan_south", "ferry_roc_ne"],
  ["ferry_hotan_south", "ferry_roc_se"],
  ["ferry_roc_ne", "ferry_central_asia"],
  ["ferry_roc_nw", "ferry_asia_minor"],
];

export const TELEPORTS = { cities: TELEPORT_CITIES, links: TELEPORT_LINKS };
export const FERRIES = { cities: FERRY_STOPS, links: FERRY_LINKS };

// Web-only dungeon floor-pad teleports (never part of OSNAV01 or Go graph data).
// Jinsi Cave 2F (region 32774): directed intra-floor pad links from normal PK2
// TeleportData/TeleportLink rows, positioned by the BMS NavMeshObj event zones
// (gate_jinsi_*). Coordinates are raw cave metres: x, y horizontal, z height.
export const CAVE_TELEPORT_NETWORKS = {
  jinsi_floor02: {
    stops: [
      { id: 58, name: "02x01_03", x: -1035.1, y: 559.6, z: 0 },
      { id: 60, name: "02x02_03", x: -374.1, y: 559.2, z: 0 },
      { id: 61, name: "02x02_06", x: -606.0, y: 326.5, z: 0 },
      { id: 62, name: "02x02_09", x: -837.6, y: 559.2, z: 0 },
      { id: 64, name: "02x02_12-2", x: -599.3, y: 790.6, z: 0 },
      { id: 65, name: "02x03_03-1", x: 168.4, y: 565.9, z: 0 },
      { id: 66, name: "02x03_03-2", x: 168.4, y: 552.5, z: 0 },
      { id: 67, name: "02x03_06-1", x: 7.1, y: 395.1, z: 0 },
      { id: 68, name: "02x03_06-2", x: -6.4, y: 395.1, z: 0 },
      { id: 69, name: "02x03_09", x: -174.6, y: 559.6, z: 0 },
      { id: 70, name: "02x03_12", x: -0.3, y: 719.7, z: 0 },
      { id: 71, name: "02x04_03", x: 792.8, y: 559.6, z: 0 },
      { id: 72, name: "02x04_06", x: 620.8, y: 403.5, z: 0 },
      { id: 73, name: "02x04_09", x: 461.0, y: 559.6, z: 0 },
      { id: 74, name: "02x04_12", x: 620.7, y: 737.0, z: 0 },
      { id: 75, name: "02x05_03", x: 1384.4, y: 559.6, z: 0 },
      { id: 76, name: "02x05_06", x: 1212.4, y: 391.1, z: 0 },
      { id: 77, name: "02x05_09", x: 1038.1, y: 559.6, z: 0 },
      { id: 78, name: "02x05_12", x: 1212.4, y: 722.8, z: 0 },
      { id: 79, name: "02x06_03", x: 1373.0, y: -2.1, z: 0 },
      { id: 80, name: "02x06_06", x: 1212.4, y: -158.7, z: 0 },
      { id: 81, name: "02x06_09", x: 1038.0, y: -2.2, z: 0 },
      { id: 82, name: "02x06_12", x: 1212.3, y: 175.1, z: 0 },
      { id: 83, name: "02x07_03", x: 792.7, y: -2.2, z: 0 },
      { id: 84, name: "02x07_09", x: 446.3, y: -2.2, z: 0 },
      { id: 85, name: "02x07_12", x: 620.6, y: 175.1, z: 0 },
      { id: 86, name: "02x08_03", x: 231.6, y: -2.6, z: 0 },
      { id: 87, name: "02x08_06", x: -0.5, y: -222.3, z: 0 },
      { id: 88, name: "02x08_09", x: -231.9, y: -2.6, z: 0 },
      { id: 89, name: "02x08_12", x: -0.5, y: 217.3, z: 0 },
      { id: 90, name: "02x09_03", x: -434.0, y: -2.2, z: 0 },
      { id: 91, name: "02x09_06", x: -606.8, y: -159.3, z: 0 },
      { id: 92, name: "02x09_09", x: -780.4, y: -2.2, z: 0 },
      { id: 93, name: "02x09_12", x: -606.8, y: 164.0, z: 0 },
      { id: 94, name: "02x10_03", x: -1035.2, y: -2.2, z: 0 },
      { id: 95, name: "02x10_06", x: -1207.2, y: -170.7, z: 0 },
      { id: 96, name: "02x10_09", x: -1380.4, y: -2.7, z: 0 },
      { id: 97, name: "02x11_03", x: -975.3, y: -582.0, z: 0 },
      { id: 98, name: "02x11_06", x: -1207.3, y: -802.1, z: 0 },
      { id: 99, name: "02x11_09", x: -1427.5, y: -582.4, z: 0 },
      { id: 100, name: "02x11_12", x: -1207.2, y: -350.0, z: 0 },
      { id: 101, name: "02x12_03", x: -433.9, y: -581.6, z: 0 },
      { id: 102, name: "02x12_09", x: -780.3, y: -581.6, z: 0 },
      { id: 104, name: "02x12_12-2", x: -599.1, y: -406.5, z: 0 },
      { id: 105, name: "02x13_03-1", x: 169.2, y: -573.9, z: 0 },
      { id: 106, name: "02x13_03-2", x: 169.2, y: -588.4, z: 0 },
      { id: 108, name: "02x13_06-2", x: -7.0, y: -745.8, z: 0 },
      { id: 109, name: "02x13_09-1", x: -169.5, y: -588.4, z: 0 },
      { id: 110, name: "02x13_09-2", x: -169.5, y: -573.9, z: 0 },
      { id: 111, name: "02x13_12-1", x: -7.0, y: -407.6, z: 0 },
      { id: 112, name: "02x13_12-2", x: 7.5, y: -407.6, z: 0 },
      { id: 113, name: "02x14_03", x: 792.8, y: -581.6, z: 0 },
      { id: 114, name: "02x14_09", x: 446.4, y: -581.6, z: 0 },
      { id: 115, name: "02x15_03", x: 1444.3, y: -582.0, z: 0 },
      { id: 116, name: "02x15_09", x: 980.8, y: -582.0, z: 0 },
      { id: 118, name: "02x16_09", x: 1636.4, y: -581.6, z: 0 },
      { id: 119, name: "02x20_09", x: 1636.4, y: 559.6, z: 0 },
      { id: 120, name: "02x30_03", x: -1643.1, y: -2.2, z: 0 },
      { id: 123, name: "02x40_09", x: 1636.3, y: -2.2, z: 0 },
      { id: 124, name: "02x50_03", x: -1643.0, y: -581.6, z: 0 },
    ],
    links: [
      [58, 62],
      [60, 69],
      [61, 93],
      [62, 58],
      [64, 78],
      [65, 73],
      [66, 84],
      [67, 72],
      [68, 89],
      [69, 60],
      [71, 77],
      [74, 70],
      [76, 82],
      [77, 71],
      [81, 83],
      [82, 76],
      [83, 81],
      [84, 86],
      [85, 72],
      [86, 84],
      [88, 90],
      [90, 88],
      [92, 94],
      [94, 92],
      [95, 100],
      [97, 102],
      [100, 95],
      [101, 109],
      [102, 97],
      [104, 87],
      [105, 73],
      [106, 114],
      [108, 98],
      [109, 101],
      [110, 60],
      [111, 91],
      [112, 80],
      [113, 116],
      [114, 106],
      [115, 118],
      [116, 113],
      [118, 115],
      [119, 75],
      [120, 96],
      [123, 79],
      [124, 99],
    ],
  },
};
