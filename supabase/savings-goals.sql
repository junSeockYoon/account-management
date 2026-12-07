-- 이미 사용 중인 데이터베이스에서 한 번만 실행한다. schema.sql 은 다시 실행하지 않는다.

create table if not exists public.savings_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  goal_type text not null check (goal_type in ('balance', 'monthly')),
  target_amount bigint not null check (target_amount between 1 and 100000000),
  category_id text references public.categories (id),
  account_id uuid,
  sort_order integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint savings_goals_balance_shape check (
    goal_type <> 'balance'
    or (category_id is null)
  ),
  constraint savings_goals_monthly_shape check (
    goal_type <> 'monthly'
    or (category_id is not null and account_id is null)
  )
);

create index if not exists savings_goals_user_active_idx
  on public.savings_goals (user_id, archived, sort_order);

alter table public.savings_goals enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'savings_goals' and policyname = '본인 목표 저금통'
  ) then
    create policy "본인 목표 저금통" on public.savings_goals
      for all to authenticated
      using (user_id = auth.uid())
      with check (user_id = auth.uid());
  end if;
end $$;
