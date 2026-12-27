import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

/** The shortcut modifier as this computer labels it. */
export const MOD = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
