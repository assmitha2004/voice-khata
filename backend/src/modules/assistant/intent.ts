/**
 * What the shopkeeper meant, in one fixed shape. Both the AI and the rule-based
 * fallback must produce this; it is validated before anything uses it.
 * The AI never touches the database: it only fills this in.
 */
import { z } from 'zod';

export const QUESTIONS = ['balance', 'has_paid', 'last_payment', 'who_owes', 'today_summary', 'pending_over_days'] as const;
export type Question = (typeof QUESTIONS)[number];

export const intentSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.literal('add_entry'),
    entry_type: z.enum(['CREDIT', 'PAYMENT']),
    customer_name: z.string().trim().min(1).max(80),
    amount_rupees: z.number().positive().max(1_000_000),
    items: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  }),
  z.object({
    intent: z.literal('ask'),
    question: z.enum(QUESTIONS),
    customer_name: z.string().trim().min(1).max(80).nullish(),
    days: z.number().int().min(1).max(365).nullish(),
  }),
  z.object({ intent: z.literal('unknown') }),
]);

export type Intent = z.infer<typeof intentSchema>;
