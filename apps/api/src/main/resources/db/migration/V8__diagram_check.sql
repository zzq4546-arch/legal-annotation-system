-- 历史快照不可改写，未采集过的确认保留 NULL。约束从本次升级后的每笔写入开始生效。
ALTER TABLE submissions ADD COLUMN diagram_confirmed boolean,
    ADD CONSTRAINT phase_diagram_confirmation
        CHECK (diagram_confirmed IS NOT DISTINCT FROM (phase='RELATING')) NOT VALID;
