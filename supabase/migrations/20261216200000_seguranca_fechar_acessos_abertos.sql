-- Segurança: fecha acessos abertos encontrados na revisão de 16/12/2026.
--
-- 1) INSERT com check = true (qualquer pessoa, até sem login, inseria em qualquer empresa) em:
--    pedidos, pedido_itens, movimentacoes, market_audits, audit_visits,
--    fechamentos_mercado_consignado, nfce_audit_log. Passa a exigir a empresa do usuário logado,
--    igual às políticas de SELECT dessas mesmas tabelas.
-- 2) configuracoes_fiscais: tirado o "OR get_user_empresa_id() IS NULL" do INSERT (deixava quem
--    não tem empresa, como o acesso público, criar configuração para qualquer empresa).
-- 3) locais: a política de proteção de UPDATE era PERMISSIVA e liberava a alteração de todos os
--    locais não-sistema de qualquer empresa. Vira RESTRITIVA (igual à de DELETE): só reduz o que a
--    política da empresa já permite.
-- 4) Permissões diretas do papel anon (sem login) de escrita nas tabelas do public: removidas.
--    O cardápio público só lê (SELECT, com RLS) e grava pelas funções rpc_* (que rodam como dono).
-- 5) Storage (produtos-imagens, cardapio-imagens, logos-empresa): só mexe em arquivos da pasta da
--    própria empresa (primeira pasta = empresa_id), ou super-admin. Leitura pública continua igual.
--
-- Para desfazer: o bloco "ROLLBACK" no final do arquivo.

begin;

-- 1) INSERTs com check = true --------------------------------------------------------------
alter policy pedidos_insert_policy on public.pedidos
  with check (empresa_id = public.get_user_empresa_id());

alter policy movimentacoes_insert_policy on public.movimentacoes
  with check (empresa_id = public.get_user_empresa_id());

alter policy market_audits_insert_policy on public.market_audits
  with check (empresa_id = public.get_user_empresa_id());

alter policy audit_visits_insert_policy on public.audit_visits
  with check (empresa_id = public.get_user_empresa_id());

alter policy fechamentos_mercado_consignado_insert on public.fechamentos_mercado_consignado
  with check (empresa_id = public.get_user_empresa_id());

alter policy nfce_audit_log_insert_policy on public.nfce_audit_log
  with check (empresa_id = public.get_user_empresa_id());

-- pedido_itens não tem empresa_id: valida pelo pedido (mesmo critério do SELECT).
alter policy pedido_itens_insert_policy on public.pedido_itens
  with check (exists (
    select 1 from public.pedidos p
    where p.id = pedido_itens.pedido_id
      and p.empresa_id = public.get_user_empresa_id()
  ));

-- 2) configuracoes_fiscais ----------------------------------------------------------------------
alter policy config_fiscais_insert_policy on public.configuracoes_fiscais
  with check (empresa_id = public.get_user_empresa_id());

-- 3) locais: proteção de UPDATE passa a ser restritiva ----------------------------------------
drop policy if exists locais_update_system_protection on public.locais;
create policy locais_update_system_protection on public.locais
  as restrictive
  for update
  to public
  using ((is_system is not true) or (nome = 'ESTOQUE BANDEJAS'));

-- 4) anon sem permissão de escrita direta ---------------------------------------------------------
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon;

-- 5) Storage: arquivos só da pasta da própria empresa --------------------------------------------
-- (funções rodam como authenticated; super-admin pode mexer em qualquer empresa)
drop policy if exists "Delete autenticado imagens produtos" on storage.objects;
drop policy if exists "Update autenticado imagens produtos" on storage.objects;
drop policy if exists "Upload autenticado imagens produtos" on storage.objects;
drop policy if exists cardapio_imagens_delete_autenticado on storage.objects;
drop policy if exists cardapio_imagens_update_autenticado on storage.objects;
drop policy if exists cardapio_imagens_upload_autenticado on storage.objects;
drop policy if exists "Logos Delete Access" on storage.objects;
drop policy if exists "Logos Update Access" on storage.objects;
drop policy if exists "Logos Upload Access" on storage.objects;

create policy imagens_empresa_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('produtos-imagens', 'cardapio-imagens', 'logos-empresa')
    and (
      (storage.foldername(name))[1] = public.get_user_empresa_id()::text
      or exists (select 1 from public.usuarios u where u.id = auth.uid() and u.is_super_admin)
    )
  );

create policy imagens_empresa_update on storage.objects
  for update to authenticated
  using (
    bucket_id in ('produtos-imagens', 'cardapio-imagens', 'logos-empresa')
    and (
      (storage.foldername(name))[1] = public.get_user_empresa_id()::text
      or exists (select 1 from public.usuarios u where u.id = auth.uid() and u.is_super_admin)
    )
  );

create policy imagens_empresa_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('produtos-imagens', 'cardapio-imagens', 'logos-empresa')
    and (
      (storage.foldername(name))[1] = public.get_user_empresa_id()::text
      or exists (select 1 from public.usuarios u where u.id = auth.uid() and u.is_super_admin)
    )
  );

commit;

-- ROLLBACK (só se algo quebrar; devolve o estado anterior, inclusive as brechas):
-- alter policy pedidos_insert_policy on public.pedidos with check (true);
-- alter policy movimentacoes_insert_policy on public.movimentacoes with check (true);
-- alter policy market_audits_insert_policy on public.market_audits with check (true);
-- alter policy audit_visits_insert_policy on public.audit_visits with check (true);
-- alter policy fechamentos_mercado_consignado_insert on public.fechamentos_mercado_consignado with check (true);
-- alter policy nfce_audit_log_insert_policy on public.nfce_audit_log with check (true);
-- alter policy pedido_itens_insert_policy on public.pedido_itens with check (true);
-- alter policy config_fiscais_insert_policy on public.configuracoes_fiscais
--   with check ((empresa_id = public.get_user_empresa_id()) or (public.get_user_empresa_id() is null));
-- drop policy if exists locais_update_system_protection on public.locais;
-- create policy locais_update_system_protection on public.locais for update to public
--   using ((is_system is not true) or (nome = 'ESTOQUE BANDEJAS'));
-- grant insert, update, delete, truncate, references, trigger on all tables in schema public to anon;
-- drop policy if exists imagens_empresa_insert on storage.objects;
-- drop policy if exists imagens_empresa_update on storage.objects;
-- drop policy if exists imagens_empresa_delete on storage.objects;
-- create policy "Upload autenticado imagens produtos" on storage.objects for insert to authenticated with check (bucket_id = 'produtos-imagens');
-- create policy "Update autenticado imagens produtos" on storage.objects for update to authenticated using (bucket_id = 'produtos-imagens');
-- create policy "Delete autenticado imagens produtos" on storage.objects for delete to authenticated using (bucket_id = 'produtos-imagens');
-- create policy cardapio_imagens_upload_autenticado on storage.objects for insert to authenticated with check (bucket_id = 'cardapio-imagens');
-- create policy cardapio_imagens_update_autenticado on storage.objects for update to authenticated using (bucket_id = 'cardapio-imagens');
-- create policy cardapio_imagens_delete_autenticado on storage.objects for delete to authenticated using (bucket_id = 'cardapio-imagens');
-- create policy "Logos Upload Access" on storage.objects for insert to public with check ((bucket_id = 'logos-empresa') and (auth.role() = 'authenticated'));
-- create policy "Logos Update Access" on storage.objects for update to public using ((bucket_id = 'logos-empresa') and (auth.role() = 'authenticated'));
-- create policy "Logos Delete Access" on storage.objects for delete to public using ((bucket_id = 'logos-empresa') and (auth.role() = 'authenticated'));
