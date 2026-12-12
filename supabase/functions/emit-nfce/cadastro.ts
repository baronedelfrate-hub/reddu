// Garante que CFOP e NCM da nota sigam o cadastro do produto, mesmo que quem montou a nota
// (uma versão antiga do app aberta no navegador, um fluxo que não manda esses campos) tenha
// mandado o padrão. Cada item da nota traz codigo_produto = os 10 primeiros caracteres do id do produto.

export type ProdutoFiscal = { id: string; ncm?: string | null; cfop_padrao?: string | null };

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

export function aplicarCadastroFiscal(payload: any, produtos: ProdutoFiscal[]): { ajustes: string[] } {
  const ajustes: string[] = [];
  if (!payload || !Array.isArray(payload.itens)) return { ajustes };
  for (const item of payload.itens) {
    const codigo = String(item?.codigo_produto ?? '').toLowerCase();
    if (codigo.length < 8) continue; // "0" ou código que não é de produto: não mexe
    const achados = produtos.filter((p) => String(p.id).toLowerCase().startsWith(codigo));
    if (achados.length !== 1) continue; // sem correspondência ou ambígua: mantém
    const p = achados[0];
    const cfop = soDigitos(p.cfop_padrao);
    if (cfop.length === 4 && soDigitos(item.cfop) !== cfop) {
      ajustes.push(`item ${item.numero_item}: CFOP ${item.cfop} -> ${cfop}`);
      item.cfop = cfop;
    }
    const ncm = soDigitos(p.ncm);
    if (ncm.length === 8 && ncm !== '00000000' && soDigitos(item.codigo_ncm) !== ncm) {
      ajustes.push(`item ${item.numero_item}: NCM ${item.codigo_ncm} -> ${ncm}`);
      item.codigo_ncm = ncm;
    }
  }
  return { ajustes };
}
