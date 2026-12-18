-- Aperta as permissões da tabela de registro do robô: o perfil authenticated só lê (SELECT).
-- TRUNCATE não passa pela segurança por linha, então ficaria possível apagar o histórico inteiro.
revoke truncate, references, trigger on public.config_alteracoes_log from authenticated;
revoke all on public.config_alteracoes_log from public;
