const colors = [
  "#4169E1", // Royal Blue
  "#E74C3C", // Bright Red
  "#2ECC71", // Emerald Green
  "#9B59B6", // Amethyst Purple
  "#F39C12", // Orange
  "#16A085", // Teal
  "#E67E22", // Dark Orange
  "#3498DB", // Bright Blue
  "#C0392B", // Dark Red
  "#27AE60", // Forest Green
  "#8E44AD", // Wisteria Purple
  "#D35400", // Pumpkin Orange
  "#2980B9", // Ocean Blue
  "#FF5733", // Coral Red
  "#1ABC9C", // Turquoise
  "#8B008B", // Dark Magenta
  "#F1C40F", // Yellow
  "#008080", // Dark Teal
  "#FF8C00", // Dark Orange
  "#4682B4", // Steel Blue
  "#8B0000", // Dark Red
  "#32CD32", // Lime Green
  "#9932CC", // Dark Orchid
  "#FF4500", // Orange Red
  "#1E90FF", // Dodger Blue
  "#DC143C", // Crimson
  "#20B2AA", // Light Sea Green
  "#BA55D3", // Medium Orchid
  "#DAA520", // Goldenrod
  "#008B8B", // Dark Cyan
  "#CD853F", // Peru
  "#6495ED", // Cornflower Blue
  "#B22222", // Fire Brick
  "#3CB371", // Medium Sea Green
  "#9370DB", // Medium Purple
  "#A0522D", // Sienna
  "#87CEEB", // Sky Blue
  "#CD5C5C", // Indian Red
  "#48D1CC", // Medium Turquoise
  "#DDA0DD", // Plum
  "#FFD700", // Gold
  "#5F9EA0", // Cadet Blue
  "#FFA07A", // Light Salmon
  "#00BFFF", // Deep Sky Blue
  "#8B4513", // Saddle Brown
  "#90EE90", // Light Green
  "#FF69B4", // Hot Pink
  "#D2691E", // Chocolate
  "#B0C4DE", // Light Steel Blue
  "#FA8072", // Salmon
  "#66CDAA", // Medium Aquamarine
  "#DB7093", // Pale Violet Red
  "#FF8C69", // Salmon Pink
  "#556B2F", // Dark Olive Green
  "#FF7F50", // Coral
  "#2E8B57", // Sea Green
  "#9400D3", // Dark Violet
  "#B8860B", // Dark Goldenrod
  "#FF6347", // Tomato
  "#40E0D0", // Turquoise
  "#DA70D6", // Orchid
  "#BDB76B", // Dark Khaki
  "#F4A460", // Sandy Brown
  "#87CEFA", // Light Sky Blue
  "#98FB98", // Pale Green
  "#C71585", // Medium Violet Red
  "#B0E0E6", // Powder Blue
  "#F08080", // Light Coral
  "#7FFFD4", // Aquamarine
  "#FFA500", // Orange
  "#FF6B6B", // Light Red
  "#00CED1", // Dark Turquoise
  "#E9967A", // Dark Salmon
  "#4B0082", // Indigo
  "#7B68EE", // Medium Slate Blue
  "#6A5ACD", // Slate Blue
  "#483D8B", // Dark Slate Blue
  "#5D478B", // Medium Purple 4
  "#8A2BE2", // Blue Violet
  "#7EC0EE", // Sky Blue 2
  "#009ACD", // Deep Sky Blue 3
  "#00868B", // Turquoise 4
  "#00C78C", // Medium Spring Green
  "#00CD66", // Spring Green 3
  "#66CD00", // Chartreuse 3
  "#CDCD00", // Yellow 3
  "#CD9B1D", // Goldenrod 3
  "#CD6600", // Dark Orange 3
  "#CD4F39", // Tomato 3
  "#CD3278", // Violet Red 3
  "#CD3333", // Brown 3
  "#8B4789", // Orchid 4
  "#8B8B00", // Yellow 4
  "#8B7355", // Rosy Brown 4
  "#8B636C", // Pink 4
  "#2F4F4F", // Dark Slate Gray
  "#FF1493", // Deep Pink
  "#800080", // Purple
  "#708090", // Slate Gray
  "#6B8E23", // Olive Drab
];

/** The palette colour for a non-negative index, repeating once the palette is exhausted. */
function getColor(i: number): string {
  return colors[i % colors.length]!;
}

export { getColor };
