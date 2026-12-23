DROP INDEX IF EXISTS uk_compute_task_receipts_quote_event;
ALTER TABLE compute_task_receipts DROP CONSTRAINT IF EXISTS compute_task_receipts_event_check;
DELETE FROM compute_task_receipts AS final_row
 WHERE final_row.event = 'final'
   AND EXISTS (
     SELECT 1 FROM compute_task_receipts AS settled_row
     WHERE settled_row.quote_id = final_row.quote_id AND settled_row.event = 'settled'
   );
ALTER TABLE compute_task_receipts DROP COLUMN IF EXISTS event;
ALTER TABLE compute_task_receipts ADD CONSTRAINT compute_task_receipts_quote_id_key UNIQUE (quote_id);
