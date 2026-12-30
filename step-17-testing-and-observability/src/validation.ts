import { z } from "zod";

/** A real calendar date: 2026-02-30 is refused here, not by the database later. */
export const isoDateSchema = z.iso.date("Use a real date, YYYY-MM-DD.");

/** Customer, product and similar IDs. No spaces or punctuation that could carry a sentence. */
export const recordIdSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Use letters, digits, dots, dashes and underscores only.");
