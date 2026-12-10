-- Integração Sicredi (API de Cobrança): configuração da empresa, log dos avisos de pagamento e campos extras nas cobranças.
--
-- sicredi_config guarda segredos (chave da API, código de acesso e tokens): RLS ligada e SEM nenhuma policy e sem
-- grant para anon/authenticated => o navegador nunca lê essa tabela. Só as Edge Functions (service role) acessam.
-- Para desfazer: drop table public.sicredi_eventos; drop table public.sicredi_config;
--                alter table public.cobrancas drop column codigo_barras, drop column provedor_ambiente;

create table if not exists public.sicredi_config (
  empresa_id uuid primary key references public.empresas(id) on delete cascade,
  ambiente text not null default 'sandbox' check (ambiente in ('sandbox', 'producao')),
  cooperativa text not null check (cooperativa ~ '^[0-9]{4}$'),
  posto text not null check (posto ~ '^[0-9]{2}$'),
  codigo_beneficiario text not null check (codigo_beneficiario ~ '^[0-9]{5}$'),
  x_api_key text,          -- token liberado pelo Sicredi no portal do desenvolvedor (um para teste e outro para produção)
  codigo_acesso text,      -- "password" gerado no Internet Banking (Cobrança > Código de Acesso)
  tipo_cobranca text not null default 'NORMAL' check (tipo_cobranca in ('NORMAL', 'HIBRIDO')),
  especie_documento text not null default 'DUPLICATA_MERCANTIL_INDICACAO',
  access_token text,
  access_expira_em timestamptz,
  refresh_token text,
  refresh_expira_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- um beneficiário de produção só pode pertencer a uma empresa (o aviso de pagamento chega identificado por ele)
create unique index if not exists sicredi_config_beneficiario_prod_uk
  on public.sicredi_config (cooperativa, posto, codigo_beneficiario) where ambiente = 'producao';

alter table public.sicredi_config enable row level security;
revoke all on public.sicredi_config from anon, authenticated;

create table if not exists public.sicredi_eventos (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid references public.empresas(id) on delete cascade,
  id_evento text,
  nosso_numero text,
  movimento text,
  resultado text,
  payload jsonb,
  created_at timestamptz not null default now()
);
create unique index if not exists sicredi_eventos_id_evento_uk on public.sicredi_eventos (id_evento) where id_evento is not null;
create index if not exists sicredi_eventos_empresa_idx on public.sicredi_eventos (empresa_id, created_at desc);

alter table public.sicredi_eventos enable row level security;
revoke all on public.sicredi_eventos from anon, authenticated;

alter table public.cobrancas
  add column if not exists codigo_barras text,
  add column if not exists provedor_ambiente text check (provedor_ambiente is null or provedor_ambiente in ('sandbox', 'producao'));

-- o mesmo boleto (nosso número) não pode estar em duas cobranças da mesma empresa/ambiente
create unique index if not exists cobrancas_provedor_uk
  on public.cobrancas (empresa_id, provedor, provedor_ambiente, provedor_id) where provedor_id is not null;
