-- Janela de envio e início agendado das campanhas de WhatsApp.
-- janela_inicio / janela_fim: horário local de Brasília (America/Sao_Paulo); fora dela a campanha espera.
-- agendada_para: a campanha só começa a enviar a partir desse momento.
-- Todos nulos = comportamento antigo (envia a qualquer hora, assim que iniciada).
alter table public.whatsapp_campanhas
  add column if not exists janela_inicio time,
  add column if not exists janela_fim time,
  add column if not exists agendada_para timestamptz;

alter table public.whatsapp_campanhas
  drop constraint if exists whatsapp_campanhas_janela_chk;
alter table public.whatsapp_campanhas
  add constraint whatsapp_campanhas_janela_chk
  check ((janela_inicio is null and janela_fim is null)
      or (janela_inicio is not null and janela_fim is not null and janela_inicio <> janela_fim));
