-- Admin tiket (Fase 12):
-- - Keputusan baru "Ganti kurir" (REASSIGN_COURIER): kurir dilepas sebelum pesanan diambil.
-- - Eskalasi tiket: waktu & catatan eskalasi (status IN_PROGRESS, prioritas HIGH).

-- AlterEnum
ALTER TYPE "TicketResolution" ADD VALUE 'REASSIGN_COURIER';

-- AlterTable
ALTER TABLE "support_tickets" ADD COLUMN     "escalated_at" TIMESTAMP(3),
ADD COLUMN     "escalation_note" TEXT;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_escalation_note_valid" CHECK (
  "escalation_note" IS NULL OR char_length("escalation_note") BETWEEN 1 AND 300
);
