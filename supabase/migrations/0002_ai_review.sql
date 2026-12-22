-- Weekly review of AI questions: who looked at them and when.
alter table logs add column if not exists reviewed_at timestamptz;
alter table logs add column if not exists reviewed_by uuid;
