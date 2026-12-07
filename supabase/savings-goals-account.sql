-- 이미 savings_goals 가 있는 데이터베이스에서 한 번만 실행한다.
-- 매달 모으기 목표에도 모으는 계좌를 연결할 수 있게 제약을 푼다.

alter table public.savings_goals
  drop constraint if exists savings_goals_monthly_shape;

alter table public.savings_goals
  add constraint savings_goals_monthly_shape check (
    goal_type <> 'monthly'
    or category_id is not null
  );
