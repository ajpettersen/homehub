import {
  Apple, Backpack, Bath, Bed, Bike, BookOpen, Brush, Clapperboard, CookingPot, Dog, Dumbbell, Footprints, Gamepad2, Gift, GlassWater, Guitar,
  Heart, HeartPulse, IceCreamCone, Moon, MonitorOff, Music, NotebookPen, Package, PersonStanding, Pill, Shirt, ShowerHead, Smile, Sparkles, Sprout, Star,
  Sun, Timer, Trash2, TreePine, Trophy, Utensils, Volleyball, WashingMachine, Wind, Zap, type LucideIcon,
} from "lucide-react";

// The pictures a routine step, a chore or a reward can use: a fixed set, no
// uploads. The keys are what the server stores; keep them in step with
// ROUTINE_ICONS in api-server/src/lib/kidRoutines.ts (test:kid-routines and
// test:kid-pictures check). Chores and rewards get theirs from the server
// (guessed from the title, or a parent's pick: lib/kidPictures.ts).
export const ROUTINE_ICON_SET: Record<string, { Icon: LucideIcon; label: string }> = {
  "sun": { Icon: Sun, label: "Wake up" },
  "moon": { Icon: Moon, label: "Night" },
  "bed": { Icon: Bed, label: "Bed" },
  "toothbrush": { Icon: Sparkles, label: "Teeth" },
  "shower": { Icon: ShowerHead, label: "Shower" },
  "bath": { Icon: Bath, label: "Bath" },
  "shirt": { Icon: Shirt, label: "Get dressed" },
  "shoes": { Icon: Footprints, label: "Shoes" },
  "hair": { Icon: Brush, label: "Hair" },
  "breakfast": { Icon: Utensils, label: "Breakfast" },
  "snack": { Icon: Apple, label: "Snack" },
  "dinner": { Icon: CookingPot, label: "Dinner" },
  "water": { Icon: GlassWater, label: "Water" },
  "medicine": { Icon: Pill, label: "Medicine" },
  "backpack": { Icon: Backpack, label: "Backpack" },
  "homework": { Icon: NotebookPen, label: "Homework" },
  "book": { Icon: BookOpen, label: "Read" },
  "music": { Icon: Music, label: "Music" },
  "practice": { Icon: Guitar, label: "Practice" },
  "tidy": { Icon: Package, label: "Tidy up" },
  "laundry": { Icon: WashingMachine, label: "Laundry" },
  "dishes": { Icon: Utensils, label: "Dishes" },
  "pet": { Icon: Dog, label: "Pet" },
  "plant": { Icon: Sprout, label: "Plants" },
  "outside": { Icon: TreePine, label: "Outside" },
  "screen-off": { Icon: MonitorOff, label: "Screens off" },
  "hug": { Icon: Heart, label: "Hug" },
  "trash": { Icon: Trash2, label: "Trash" },
  "movie": { Icon: Clapperboard, label: "Movie" },
  "game": { Icon: Gamepad2, label: "Game" },
  "treat": { Icon: IceCreamCone, label: "Treat" },
  "gift": { Icon: Gift, label: "Gift" },
  // Kids' workouts on the gym screen (Kids → Routines → Shows on: Gym screen).
  "dumbbell": { Icon: Dumbbell, label: "Weights" },
  "run": { Icon: Wind, label: "Run" },
  "jump": { Icon: Zap, label: "Jump" },
  "bike": { Icon: Bike, label: "Bike" },
  "stretch": { Icon: PersonStanding, label: "Stretch" },
  "timer": { Icon: Timer, label: "Timed" },
  "heart": { Icon: HeartPulse, label: "Cardio" },
  "ball": { Icon: Volleyball, label: "Ball" },
  "trophy": { Icon: Trophy, label: "Trophy" },
  "star": { Icon: Star, label: "Anything" },
};

export const ROUTINE_ICON_KEYS = Object.keys(ROUTINE_ICON_SET);

export function routineIcon(key: string): LucideIcon {
  return ROUTINE_ICON_SET[key]?.Icon ?? Smile;
}
