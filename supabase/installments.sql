-- 이미 사용 중인 데이터베이스에서 한 번만 실행한다. schema.sql 은 다시 실행하지 않는다.
-- 신용카드 할부: 총액을 회차 거래로 나눠 저장한다.

alter table public.transactions
  add column if not exists installment_group_id uuid;

alter table public.transactions
  add column if not exists installment_months smallint;

alter table public.transactions
  add column if not exists installment_index smallint;

alter table public.transactions
  add column if not exists installment_total bigint;

alter table public.transactions
  drop constraint if exists transactions_installment_shape;

alter table public.transactions
  add constraint transactions_installment_shape check (
    (
      installment_group_id is null
      and installment_months is null
      and installment_index is null
      and installment_total is null
    )
    or (
      installment_group_id is not null
      and installment_months between 2 and 36
      and installment_index between 1 and installment_months
      and installment_total between 1 and 100000000
    )
  );

create index if not exists transactions_installment_group_idx
  on public.transactions (user_id, installment_group_id)
  where installment_group_id is not null;
