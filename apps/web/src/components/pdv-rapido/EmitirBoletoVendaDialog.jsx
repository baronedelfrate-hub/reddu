import React, { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, FileText, CheckCircle2, AlertTriangle } from 'lucide-react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { consultarCnpj } from '@/utils/cnpj';
import { sicredi, abrirPdfBase64 } from '@/services/sicredi';
import { formatMoney } from '@/utils/currencyFormatter';
import { cnpjMask, cpfMask } from '@/components/fiscal/CPFNaNotaInput';

const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');
const somaDias = (dias) => {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Número da nota (nNF) a partir da chave de acesso de 44 dígitos (posições 26 a 34).
export const numeroDaChave = (chave) => {
  const c = soDigitos(chave);
  return c.length === 44 ? String(Number(c.slice(25, 34))) : '';
};

/**
 * Aberta depois de uma venda do PDV rápido paga (em parte ou no todo) em boleto.
 * Registra a cobrança (Fiscal > Cobranças) já com cliente, valor, número da nota e referência da venda,
 * e emite o boleto no Sicredi. Só o vencimento precisa ser informado.
 */
export default function EmitirBoletoVendaDialog({ open, onClose, documento, valor, vendaRef, notaChave }) {
  const { empresaId, user } = useAuth();
  const { toast } = useToast();
  const doc = soDigitos(documento);
  const [cliente, setCliente] = useState(null); // { id?, razao_social, dados? }
  const [carregandoCliente, setCarregandoCliente] = useState(false);
  const [nomeManual, setNomeManual] = useState('');
  const [vencimento, setVencimento] = useState(somaDias(7));
  const [numeroNota, setNumeroNota] = useState('');
  const [notaEditada, setNotaEditada] = useState(false);
  const [emitindo, setEmitindo] = useState(false);
  const [resultado, setResultado] = useState(null); // { ok, msg }
  const cobrancaRef = useRef(null); // cobrança já registrada nesta venda (evita duplicar se tentar de novo)

  useEffect(() => { if (open) { setVencimento(somaDias(7)); setResultado(null); cobrancaRef.current = null; setNotaEditada(false); setNumeroNota(''); setNomeManual(''); } }, [open]);

  // A nota é emitida em segundo plano: quando a chave chega, preenche o número (se a pessoa ainda não digitou outro).
  useEffect(() => { if (!notaEditada) setNumeroNota(numeroDaChave(notaChave)); }, [notaChave, notaEditada]);

  // Cliente: cadastro existente; senão, Receita (CNPJ) para cadastrar com um clique.
  useEffect(() => {
    if (!open || !empresaId || !doc) return undefined;
    let cancelado = false;
    setCarregandoCliente(true);
    setCliente(null);
    (async () => {
      const { data: cli } = await supabase.from('clientes_cobranca').select('id, razao_social').eq('empresa_id', empresaId).eq('documento', doc).maybeSingle();
      if (cancelado) return;
      if (cli) { setCliente(cli); setCarregandoCliente(false); return; }
      if (doc.length === 14) {
        const r = await consultarCnpj(doc);
        if (cancelado) return;
        if (r.ok) { setCliente({ razao_social: r.dados.razao_social, dados: r.dados }); }
      }
      setCarregandoCliente(false);
    })();
    return () => { cancelado = true; };
  }, [open, empresaId, doc]);

  // Registra cliente (se faltar) e a cobrança em Fiscal > Cobranças. Devolve o id da cobrança.
  const registrarCobranca = async () => {
    if (cobrancaRef.current) return cobrancaRef.current;
    let clienteId = cliente?.id;
    if (!clienteId) {
      const d = cliente?.dados;
      const razao = (d?.razao_social || nomeManual).trim();
      if (!razao) throw new Error('Informe o nome do cliente.');
      const { data: novo, error: eCli } = await supabase.from('clientes_cobranca').insert({
        empresa_id: empresaId, documento: doc, razao_social: razao, nome_fantasia: d?.nome_fantasia || null,
        email: d?.email || null, telefone: d?.telefone || null, cep: d?.cep || null, logradouro: d?.logradouro || null,
        numero: d?.numero || null, complemento: d?.complemento || null, bairro: d?.bairro || null, municipio: d?.municipio || null,
        uf: d?.uf || null, ie_isento: false,
      }).select('id, razao_social').maybeSingle();
      if (eCli) throw eCli;
      clienteId = novo?.id;
      if (!clienteId) throw new Error('Não consegui cadastrar o cliente.');
      setCliente(novo);
    }
    const nota = numeroNota.trim();
    const { data: cob, error: eCob } = await supabase.from('cobrancas').insert({
      empresa_id: empresaId, cliente_id: clienteId, created_by: user?.id || null,
      descricao: `Venda ${vendaRef || 'PDV'}${nota ? ` - NF ${nota}` : ''}`,
      valor: Math.round(Number(valor) * 100) / 100, vencimento,
      numero_documento: nota || null, nota_fiscal_ref: nota || null, pedido_ref: vendaRef || null,
    }).select('id').maybeSingle();
    if (eCob) throw eCob;
    if (!cob?.id) throw new Error('Não consegui registrar a cobrança.');
    cobrancaRef.current = cob.id;
    return cob.id;
  };

  const vencimentoOk = () => {
    if (!vencimento || vencimento < somaDias(0)) { toast({ title: 'Informe um vencimento de hoje em diante', variant: 'destructive' }); return false; }
    return true;
  };

  const emitir = async () => {
    if (!vencimentoOk()) return;
    setEmitindo(true);
    setResultado(null);
    try {
      const id = await registrarCobranca();
      try {
        await sicredi.emitirBoleto(id);
      } catch (e) {
        setResultado({ ok: false, msg: `A cobrança ficou registrada em Fiscal > Cobranças, mas o Sicredi não emitiu o boleto: ${e.message}. Você pode tentar de novo aqui ou emitir por lá.` });
        return;
      }
      try { const via = await sicredi.segundaVia(id); abrirPdfBase64(via.base64); } catch { /* o boleto já foi emitido; o PDF abre em Cobranças */ }
      setResultado({ ok: true, msg: 'Boleto emitido no Sicredi. O PDF abriu em outra aba (se não abriu, use "Ver boleto" em Fiscal > Cobranças).' });
      toast({ title: 'Boleto emitido', className: 'bg-emerald-600 text-white border-none' });
    } catch (e) {
      setResultado({ ok: false, msg: `Não foi possível preparar o boleto: ${e.message}` });
    } finally {
      setEmitindo(false);
    }
  };

  // "Emitir depois": não perde a venda a receber — deixa a cobrança registrada para emitir em Fiscal > Cobranças.
  const emitirDepois = async () => {
    if (resultado?.ok || cobrancaRef.current) { onClose(); return; }
    if (!vencimentoOk()) return;
    setEmitindo(true);
    try {
      await registrarCobranca();
      toast({ title: 'Cobrança registrada', description: 'Emita o boleto quando quiser em Fiscal > Cobranças.' });
      onClose();
    } catch (e) {
      setResultado({ ok: false, msg: `Não consegui registrar a cobrança: ${e.message}` });
    } finally {
      setEmitindo(false);
    }
  };

  const mask = doc.length > 11 ? cnpjMask(doc) : cpfMask(doc);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !emitindo) emitirDepois(); }}>
      <DialogContent className="sm:max-w-[440px] w-[95vw] rounded-xl" data-testid="dialogo-boleto-venda">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileText className="h-5 w-5 text-violet-600" /> Emitir boleto da venda</DialogTitle>
          <DialogDescription>Venda registrada. Confira os dados e informe o vencimento para emitir o boleto.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <div className="rounded-lg border bg-gray-50 p-3 text-sm space-y-1">
            <div className="flex justify-between gap-3"><span className="text-gray-500">Cliente</span>
              <span className="font-semibold text-right" data-testid="boleto-cliente">
                {carregandoCliente ? 'Buscando...' : (cliente?.razao_social || '—')}
              </span>
            </div>
            <div className="flex justify-between"><span className="text-gray-500">CPF/CNPJ</span><span className="font-medium">{mask}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Valor do boleto</span><span className="font-black text-gray-900" data-testid="boleto-valor">{formatMoney(valor)}</span></div>
            {vendaRef && <div className="flex justify-between"><span className="text-gray-500">Venda</span><span className="font-medium">{vendaRef}</span></div>}
          </div>

          {!carregandoCliente && !cliente && (
            <div className="space-y-1">
              <Label className="text-xs text-gray-700">Nome do cliente (não encontrado na Receita nem no cadastro)</Label>
              <Input value={nomeManual} onChange={(e) => setNomeManual(e.target.value)} placeholder="Razão social ou nome" data-testid="boleto-nome-manual" />
            </div>
          )}
          {!carregandoCliente && cliente && !cliente.id && (
            <p className="text-[11px] text-amber-700">Cliente ainda não cadastrado: será cadastrado com os dados da Receita ao emitir.</p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="boleto-venc" className="text-xs text-gray-700">Vencimento</Label>
              <Input id="boleto-venc" type="date" min={somaDias(0)} value={vencimento} onChange={(e) => setVencimento(e.target.value)} data-testid="boleto-vencimento" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="boleto-nota" className="text-xs text-gray-700">Nº da nota (se houver)</Label>
              <Input id="boleto-nota" value={numeroNota} onChange={(e) => { setNotaEditada(true); setNumeroNota(e.target.value); }} placeholder={notaChave ? '' : 'aguardando nota...'} data-testid="boleto-numero-nota" />
            </div>
          </div>

          {resultado && (
            <div className={`rounded-lg border p-3 text-xs flex items-start gap-2 ${resultado.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`} data-testid="boleto-resultado">
              {resultado.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" /> : <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />}
              <span>{resultado.msg}</span>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={emitirDepois} disabled={emitindo || (!resultado?.ok && !cobrancaRef.current && (carregandoCliente || (!cliente && !nomeManual.trim())))} data-testid="boleto-fechar">{resultado?.ok ? 'Fechar' : 'Emitir depois'}</Button>
          {!resultado?.ok && (
            <Button onClick={emitir} disabled={emitindo || carregandoCliente || (!cliente && !nomeManual.trim())} className="gap-2" data-testid="boleto-emitir">
              {emitindo ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Emitir boleto
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
