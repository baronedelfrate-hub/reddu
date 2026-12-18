-- Registro de quem liga/desliga o robô e a IA do WhatsApp (empresas.cardapio_config).
-- Motivo: o robô ficou desligado e ninguém soube quem nem quando mudou. A tela grava direto na
-- empresa, então o registro é feito por gatilho no banco (vale para a barra de atalhos, a tela
-- de configuração do WhatsApp e qualquer outra origem).
-- Tabela separada de logs_auditoria, que tem checagem de valores fixos em "entidade" e "acao".

create table if not exists public.config_alteracoes_log (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  usuario_id uuid,
  chave text not null,
  valor_antes boolean,
  valor_depois boolean,
  origem text,
  created_at timestamptz not null default now()
);

create index if not exists config_alteracoes_log_empresa_data_idx
  on public.config_alteracoes_log (empresa_id, created_at desc);

alter table public.config_alteracoes_log enable row level security;

-- Só leitura, e só da própria empresa. Quem grava é o gatilho (security definer).
drop policy if exists config_alteracoes_log_select on public.config_alteracoes_log;
create policy config_alteracoes_log_select on public.config_alteracoes_log
  for select to authenticated
  using (empresa_id = public.get_user_empresa_id());

revoke all on public.config_alteracoes_log from anon;
revoke insert, update, delete on public.config_alteracoes_log from authenticated;

create or replace function public.registrar_alteracao_robo_whatsapp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  chave text;
  antes boolean;
  depois boolean;
  quem uuid := auth.uid();
  onde text := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'sistema');
begin
  foreach chave in array array['whatsapp_bot_ativo', 'whatsapp_ia_ativa'] loop
    antes := coalesce((old.cardapio_config ->> chave)::boolean, false);
    depois := coalesce((new.cardapio_config ->> chave)::boolean, false);
    if antes is distinct from depois then
      insert into public.config_alteracoes_log (empresa_id, usuario_id, chave, valor_antes, valor_depois, origem)
      values (new.id, quem, chave, antes, depois, onde);
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists trg_registrar_alteracao_robo_whatsapp on public.empresas;
create trigger trg_registrar_alteracao_robo_whatsapp
  after update of cardapio_config on public.empresas
  for each row
  when (old.cardapio_config is distinct from new.cardapio_config)
  execute function public.registrar_alteracao_robo_whatsapp();
