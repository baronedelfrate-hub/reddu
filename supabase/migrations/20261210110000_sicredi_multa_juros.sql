-- Multa e juros padrão dos boletos Sicredi (por empresa). Vazio = não cobra.
-- Multa: percentual único sobre o valor, após o vencimento. Juros: percentual ao mês, após o vencimento.
-- Para desfazer: alter table public.sicredi_config drop column multa_percentual, drop column juros_mensal_percentual;
alter table public.sicredi_config
  add column if not exists multa_percentual numeric(5,2) check (multa_percentual is null or (multa_percentual > 0 and multa_percentual <= 20)),
  add column if not exists juros_mensal_percentual numeric(5,2) check (juros_mensal_percentual is null or (juros_mensal_percentual > 0 and juros_mensal_percentual <= 20));
