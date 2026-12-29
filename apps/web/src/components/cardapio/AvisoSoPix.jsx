import React, { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import MascoteCoxinha from '@/components/cardapio/MascoteCoxinha';

// Aviso temporário na abertura do cardápio: "só PIX por enquanto; para pagar no cartão, chame no WhatsApp".
// Liga/desliga em empresas.cardapio_config.aviso_so_pix (true/false), sem precisar publicar o sistema de novo.
// Aparece uma vez por visita (sessionStorage); quem vai pagar com PIX só fecha e segue o pedido.
export default function AvisoSoPix({ ativo, whatsapp, empresaId, nomeLoja }) {
  const [aberto, setAberto] = useState(false);
  const chave = `aviso_so_pix_${empresaId || ''}`;

  useEffect(() => {
    if (!ativo || !empresaId) return;
    try {
      if (sessionStorage.getItem(chave) === '1') return;
    } catch { /* navegação privada: mostra mesmo assim */ }
    setAberto(true);
  }, [ativo, empresaId, chave]);

  const fechar = () => {
    setAberto(false);
    try { sessionStorage.setItem(chave, '1'); } catch { /* ignora */ }
  };

  if (!ativo) return null;

  let digitos = String(whatsapp || '').replace(/\D/g, '');
  if (digitos.length === 10 || digitos.length === 11) digitos = `55${digitos}`;
  const link = digitos
    ? `https://wa.me/${digitos}?text=${encodeURIComponent(`Olá${nomeLoja ? `, ${nomeLoja}` : ''}! Quero pagar meu pedido no cartão de crédito.`)}`
    : null;

  return (
    <Dialog open={aberto} onOpenChange={(open) => { if (!open) fechar(); }}>
      <DialogContent className="max-w-sm rounded-2xl border-2 border-amber-400 bg-gradient-to-br from-amber-50 to-amber-100 p-5" data-testid="aviso-so-pix">
        <style>{`
          @keyframes avisoPixFlutua { 0%,100% { transform: translateY(0) rotate(-2deg); } 50% { transform: translateY(-8px) rotate(2deg); } }
          @keyframes avisoPixPulsa { 0%,100% { box-shadow: 0 0 0 0 rgba(22,163,74,.55); } 50% { box-shadow: 0 0 0 7px rgba(22,163,74,0); } }
          .aviso-pix-mascote { animation: avisoPixFlutua 2.2s ease-in-out infinite; transform-origin: 50% 100%; }
          .aviso-pix-selo { animation: avisoPixPulsa 1.6s ease-in-out infinite; }
          @media (prefers-reduced-motion: reduce) { .aviso-pix-mascote, .aviso-pix-selo { animation: none; } }
        `}</style>
        <DialogHeader className="items-center text-center space-y-2">
          <MascoteCoxinha estado="aviso" className="aviso-pix-mascote" style={{ width: 104, height: 'auto' }} />
          <DialogTitle className="text-xl font-extrabold text-amber-800">Aviso temporário</DialogTitle>
          <DialogDescription className="text-base text-gray-800 leading-snug">
            No momento estamos aceitando apenas pagamento via{' '}
            <b className="aviso-pix-selo inline-block rounded-md bg-green-600 px-1.5 text-white">PIX</b>.
            <br />
            Se você quiser pagar no <b>cartão de crédito</b>, é só nos chamar no WhatsApp.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-3 space-y-2">
          {link && (
            <a
              href={link} target="_blank" rel="noreferrer"
              className="flex items-center justify-center gap-2 rounded-xl bg-green-600 px-4 py-3 text-base font-extrabold text-white hover:bg-green-700"
              data-testid="aviso-so-pix-whatsapp"
            >
              Chamar no WhatsApp
            </a>
          )}
          <Button type="button" variant="outline" className="w-full bg-white text-base" onClick={fechar} data-testid="aviso-so-pix-fechar">
            Vou pagar com PIX, continuar o pedido
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
