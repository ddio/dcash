-- 分開付款：pay_account 以外的付款來源各付多少，其餘由 pay_account 付
ALTER TABLE entries ADD COLUMN pay_extra TEXT NOT NULL DEFAULT '[]';   -- JSON: [{account, amount}]
