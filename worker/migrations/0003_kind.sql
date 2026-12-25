-- 條目種類：expense（支出）、income（現金收入）、transfer（領錢、存錢：從 pay_account 轉到 splits 裡的科目）
ALTER TABLE entries ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense';
