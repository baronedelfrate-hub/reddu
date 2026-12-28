-- Disparos do WhatsApp com imagem: a campanha pode ter uma imagem (arquivo no bucket
-- whatsapp-media, pasta da empresa) enviada junto, com a mensagem como legenda.
alter table public.whatsapp_campanhas add column if not exists imagem_url text;
