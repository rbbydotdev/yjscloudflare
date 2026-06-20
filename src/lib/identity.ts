// A stable, friendly per-browser identity for presence + remote cursors.
// Persisted in localStorage so a reload keeps the same name/color.

export interface User {
  name: string;
  color: string;
}

const NAMES = [
  "Otter", "Heron", "Marten", "Lynx", "Wren", "Ibex", "Tern", "Vole",
  "Finch", "Stoat", "Crane", "Shrike", "Plover", "Dace", "Newt", "Hare",
];

// A calm, distinguishable palette (no near-duplicates).
const COLORS = [
  "#ef4444", "#f97316", "#f59e0b", "#84cc16", "#10b981", "#06b6d4",
  "#3b82f6", "#6366f1", "#8b5cf6", "#d946ef", "#ec4899", "#14b8a6",
];

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function getUser(): User {
  const KEY = "fugue.user";
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return JSON.parse(saved) as User;
  } catch {
    /* ignore */
  }
  const user: User = {
    name: `${pick(NAMES)} ${Math.floor(Math.random() * 90) + 10}`,
    color: pick(COLORS),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(user));
  } catch {
    /* ignore */
  }
  return user;
}

export function initials(name: string): string {
  return name
    .split(/[\s-]+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}
