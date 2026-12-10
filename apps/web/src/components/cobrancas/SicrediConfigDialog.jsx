import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { sicredi } from '@/services/sicredi';

const ESPECIES = [
  ['DUPLICATA_MERCANTIL_INDICACAO', 'Duplicata mercantil'], ['DUPLICATA_SERVICO_INDICACAO', 'Duplicata de serviço'],
  ['RECIBO', 'Recibo'], ['NOTA_DEBITO', 'Nota de débito'], ['NOTA_PROMISSORIA', 'Nota promissória'], ['OUTROS', 'Outros'],
];
const VAZIO = { ambiente: 'sandbox', cooperativa: '', posto: '', codigo_beneficiario: '', x_api_key: '', codigo_acesso: '', tipo_cobranca: 'NORMAL', especie_documento: 'DUPLICATA_MERCANTIL_INDICACAO', multa_percentual: '', juros_mensal_percentual: '' };
const selectCls = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

// Configuração do Sicredi. Os segredos (chave da API e código de acesso) são digitados aqui,
// nunca exibidos de volta: o painel só mostra se estão configurados.
export default function SicrediConfigDialog({ aberto, onFechar, status, onSalvo }) {
  const { toast } = useToast();
  const [f, setF] = useState(VAZIO);
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [wh, setWh] = useState(null); // { carregando, registrado, url_correta, erro }

  useEffect(() => {
    if (!aberto) return;
    setResultado(null);
    setWh(null);
    setF(status?.configurado
      ? { ...VAZIO, ambiente: status.ambiente, cooperativa: status.cooperativa, posto: status.posto, codigo_beneficiario: status.codigo_beneficiario, tipo_cobranca: status.tipo_cobranca, especie_documento: status.especie_documento,
          multa_percentual: status.multa_percentual != null ? String(status.multa_percentual).replace('.', ',') : '',
          juros_mensal_percentual: status.juros_mensal_percentual != null ? String(status.juros_mensal_percentual).replace('.', ',') : '' }
      : VAZIO);
  }, [aberto, status]);

  const set = (k) => (v) => setF((o) => ({ ...o, [k]: v }));
  const soNum = (n) => (e) => set(n)(e.target.value.replace(/\D/g, ''));

  const salvar = async () => {
    setSalvando(true);
    try {
      await sicredi.salvarConfig(f);
      toast({ title: 'Configuração do Sicredi salva' });
      setF((o) => ({ ...o, x_api_key: '', codigo_acesso: '' }));
      onSalvo?.();
      return true;
    } catch (e) {
      toast({ title: 'Não foi possível salvar', description: e.message, variant: 'destructive' });
      return false;
    } finally { setSalvando(false); }
  };

  const testar = async () => {
    if (!(await salvar())) return;
    setTestando(true); setResultado(null);
    try { await sicredi.testarConexao(); setResultado({ ok: true, msg: 'Conexão com o Sicredi funcionando.' }); }
    catch (e) { setResultado({ ok: false, msg: e.message }); }
    finally { setTestando(false); }
  };

  const avisoDisponivel = !!status?.pronto && status?.ambiente === 'producao';
  const avisoAutomatico = async (registrar) => {
    setWh({ carregando: true });
    try {
      const r = await (registrar ? sicredi.registrarWebhook() : sicredi.webhookStatus());
      setWh(r);
      if (registrar && r.registrado) toast({ title: r.criado ? 'Aviso automático ativado' : 'O aviso automático já estava ativo' });
    } catch (e) { setWh({ erro: e.message }); }
  };

  const exemploTeste = () => setF((o) => ({ ...o, ambiente: 'sandbox', cooperativa: '6789', posto: '03', codigo_beneficiario: '12345', codigo_acesso: 'teste123' }));

  return (
    <Dialog open={aberto} onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" data-testid="dlg-sicredi">
        <DialogHeader>
          <DialogTitle>Integração com o Sicredi</DialogTitle>
          <DialogDescription>Emissão de boletos e baixa automática. Chave e código de acesso ficam guardados no servidor e não aparecem mais depois de salvos.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-xs text-gray-900">Ambiente</Label>
            <select className={selectCls} value={f.ambiente} onChange={(e) => set('ambiente')(e.target.value)} data-testid="sic-ambiente">
              <option value="sandbox">Teste (sandbox) — boletos não valem de verdade</option>
              <option value="producao">Produção — boletos reais</option>
            </select>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div><Label htmlFor="sic-coop" className="text-xs text-gray-900">Cooperativa (4)</Label><Input id="sic-coop" inputMode="numeric" maxLength={4} value={f.cooperativa} onChange={soNum('cooperativa')} /></div>
            <div><Label htmlFor="sic-posto" className="text-xs text-gray-900">Posto (2)</Label><Input id="sic-posto" inputMode="numeric" maxLength={2} value={f.posto} onChange={soNum('posto')} /></div>
            <div><Label htmlFor="sic-benef" className="text-xs text-gray-900">Beneficiário (5)</Label><Input id="sic-benef" inputMode="numeric" maxLength={5} value={f.codigo_beneficiario} onChange={soNum('codigo_beneficiario')} /></div>
          </div>
          <div>
            <Label htmlFor="sic-chave" className="text-xs text-gray-900">Chave da API (token do portal do desenvolvedor) {status?.tem_chave && <span className="text-green-700">· configurada</span>}</Label>
            <Input id="sic-chave" type="password" autoComplete="off" value={f.x_api_key} onChange={(e) => set('x_api_key')(e.target.value)} placeholder={status?.tem_chave ? 'Deixe em branco para manter' : ''} />
          </div>
          <div>
            <Label htmlFor="sic-acesso" className="text-xs text-gray-900">Código de acesso (gerado no Internet Banking) {status?.tem_codigo_acesso && <span className="text-green-700">· configurado</span>}</Label>
            <Input id="sic-acesso" type="password" autoComplete="off" value={f.codigo_acesso} onChange={(e) => set('codigo_acesso')(e.target.value)} placeholder={status?.tem_codigo_acesso ? 'Deixe em branco para manter' : ''} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs text-gray-900">Tipo de cobrança</Label>
              <select className={selectCls} value={f.tipo_cobranca} onChange={(e) => set('tipo_cobranca')(e.target.value)}>
                <option value="NORMAL">Boleto normal</option><option value="HIBRIDO">Híbrido (boleto + Pix)</option>
              </select>
            </div>
            <div>
              <Label className="text-xs text-gray-900">Espécie do documento</Label>
              <select className={selectCls} value={f.especie_documento} onChange={(e) => set('especie_documento')(e.target.value)}>
                {ESPECIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="sic-multa" className="text-xs text-gray-900">Multa após o vencimento (%)</Label>
              <Input id="sic-multa" inputMode="decimal" placeholder="Ex.: 2 (vazio = não cobra)" value={f.multa_percentual} onChange={(e) => set('multa_percentual')(e.target.value.replace(/[^\d.,]/g, ''))} />
            </div>
            <div>
              <Label htmlFor="sic-juros" className="text-xs text-gray-900">Juros ao mês (%)</Label>
              <Input id="sic-juros" inputMode="decimal" placeholder="Ex.: 1 (vazio = não cobra)" value={f.juros_mensal_percentual} onChange={(e) => set('juros_mensal_percentual')(e.target.value.replace(/[^\d.,]/g, ''))} />
            </div>
          </div>
          <p className="text-xs text-gray-500">Valem para todos os boletos emitidos daqui para frente e são cobrados só depois do vencimento. Boletos já emitidos não mudam.</p>
          <button type="button" className="text-xs text-sky-700 underline" onClick={exemploTeste} data-testid="sic-exemplo">Preencher com os dados públicos de teste do Sicredi</button>
          <p className="text-xs text-gray-500">No teste ainda falta colar a chave da API do seu portal do desenvolvedor.</p>
          {avisoDisponivel && (
            <div className="rounded-lg border p-3 space-y-2" data-testid="bloco-webhook">
              <p className="text-sm font-semibold text-gray-900">Aviso automático de pagamento</p>
              <p className="text-xs text-gray-500">Com ele ativo, o Sicredi avisa o sistema quando um boleto é pago e a cobrança é baixada sozinha. Sem ele, use "Atualizar pagamentos".</p>
              <div className="flex gap-2 flex-wrap">
                <Button type="button" size="sm" variant="outline" disabled={!!wh?.carregando} onClick={() => avisoAutomatico(false)} data-testid="wh-verificar">Verificar</Button>
                <Button type="button" size="sm" disabled={!!wh?.carregando} onClick={() => avisoAutomatico(true)} data-testid="wh-ativar">{wh?.carregando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Ativar aviso automático'}</Button>
              </div>
              {wh && !wh.carregando && (
                <p className={`text-xs ${wh.erro ? 'text-red-700' : wh.registrado && wh.url_correta ? 'text-green-700' : 'text-amber-700'}`} data-testid="wh-resultado">
                  {wh.erro ? wh.erro
                    : !wh.registrado ? 'Ainda não ativado.'
                      : !wh.url_correta ? 'Já existe um aviso cadastrado no Sicredi apontando para outro endereço. Fale com o suporte antes de mudar.'
                        : `Ativo (contrato ${String(wh.contrato_status || '').toLowerCase()}, endereço ${String(wh.url_status || '').toLowerCase()}).`}
                </p>
              )}
            </div>
          )}
          {resultado && <div className={`rounded-lg border p-2 text-sm ${resultado.ok ? 'border-green-200 bg-green-50 text-green-700' : 'border-red-200 bg-red-50 text-red-700'}`} data-testid="sic-resultado">{resultado.msg}</div>}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onFechar}>Fechar</Button>
          <Button variant="outline" onClick={testar} disabled={salvando || testando} data-testid="sic-testar">{testando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar e testar conexão'}</Button>
          <Button onClick={async () => { if (await salvar()) onFechar(); }} disabled={salvando || testando} data-testid="sic-salvar">{salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
