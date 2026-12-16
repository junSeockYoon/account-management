-- 계좌에서 신용카드 대금을 갚는 이체를 허용한다.
-- schema.sql 은 실행하지 않는다. 이미 반영된 데이터베이스에서 이 파일만 실행한다.
alter table public.transactions drop constraint if exists transactions_shape;

alter table public.transactions
  add constraint transactions_shape check (
    (
      type = 'expense'
      and expense_class is not null
      and to_account_id is null
      and to_savings_id is null
      and (
        (payment_method = 'card' and card_id is not null and account_id is null)
        or (payment_method in ('account', 'cash') and account_id is not null and card_id is null)
      )
    )
    or (
      type = 'income'
      and expense_class is null
      and payment_method in ('account', 'cash')
      and account_id is not null
      and card_id is null
      and to_account_id is null
      and to_savings_id is null
    )
    or (
      type = 'transfer'
      and expense_class is null
      and payment_method = 'account'
      and account_id is not null
      and card_id is null
      and (
        (to_account_id is not null and to_savings_id is null and to_account_id <> account_id)
        or (to_account_id is null and to_savings_id is not null)
      )
    )
    or (
      type = 'transfer'
      and expense_class is null
      and payment_method = 'account'
      and account_id is not null
      and card_id is not null
      and to_account_id is null
      and to_savings_id is null
    )
  );
