-- NF-e para cliente CNPJ que é contribuinte de ICMS exige a Inscrição Estadual (IE) do destinatário
-- (a SEFAZ rejeita com o código 232 quando falta). Guardamos a IE no cadastro de clientes fiscais.
alter table public.clientes_cobranca
  add column if not exists inscricao_estadual text check (inscricao_estadual is null or inscricao_estadual ~ '^[0-9]{2,14}$'),
  add column if not exists ie_isento boolean not null default false;

-- Para desfazer: alter table public.clientes_cobranca drop column inscricao_estadual, drop column ie_isento;
