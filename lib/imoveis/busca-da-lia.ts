/**
 * A BUSCA DA LIA (ticket M05) — a regra pura por trás de `crm_buscar_imoveis`.
 *
 * Quem transforma "casa em Gravataí até 400 mil com 3 quartos" em filtros é o
 * modelo, ao preencher a chamada da ferramenta. Daqui para a frente nada é
 * texto livre: só os campos-base e os campos personalizados marcados "usar na
 * busca" filtram, e a descrição do imóvel nunca entra.
 *
 * Só imóvel `disponivel` volta — reservado, vendido, alugado e inativo nunca
 * são oferecidos (M02). No máximo 3, do mais barato para o mais caro.
 */
import { ROTULO_DO_TIPO, type Finalidade, type TipoDeImovel } from "@/lib/imoveis/cadastro";
import { nomeComparavel, type CampoPersonalizado, type ValorDeCampo } from "@/lib/imoveis/campos";
import { filtrarImoveis } from "@/lib/imoveis/filtros";
import type { Imovel } from "@/lib/imoveis/servidor";
import { formatCents } from "@/lib/money";

/** Quantos imóveis a Lia envia de uma vez. */
export const TETO_DA_BUSCA = 3;

export interface PedidoDeBusca {
  cidade?: string;
  finalidade?: Finalidade;
  tipo?: TipoDeImovel;
  preco_min_cents?: number;
  preco_max_cents?: number;
  quartos_min?: number;
  /**
   * Campos personalizados, pelo NOME que a pessoa usou ("piscina", "Piscina").
   * Sim/não pede o valor exato; número é "a partir de"; lista é a opção.
   */
  campos?: Record<string, ValorDeCampo>;
}

export interface ImovelEncontrado {
  codigo: string;
  tipo: TipoDeImovel;
  preco_cents: number;
  moeda: string;
  quartos: number | null;
  bairro: string | null;
  cidade: string;
  link: string | null;
  /** O texto que vai como legenda da foto. */
  legenda: string;
}

export interface ResultadoDaBusca {
  imoveis: ImovelEncontrado[];
  /** Quantos casam com o pedido, antes do teto de 3. */
  total_compativeis: number;
  /**
   * Os campos pedidos que NÃO filtraram: não existem, ou o gestor não os marcou
   * "usar na busca". A Lia precisa saber, para não dizer que o imóvel tem.
   */
  criterios_ignorados: string[];
  /** Só quando nada casou: o que a Lia pode propor afrouxar. Nunca traz imóvel. */
  sugestao?: SugestaoDeFlexibilizar;
}

/**
 * O critério que, retirado SOZINHO, traria imóveis — e quantos. `criterio: null`
 * quando nenhum resolve sozinho: a Lia pergunta o que a pessoa aceita mudar.
 * Só a contagem sai daqui, nunca código, preço ou bairro de um imóvel: o
 * ticket pede a sugestão "sem citar nenhum imóvel".
 */
export interface SugestaoDeFlexibilizar {
  /** Chave do pedido (`preco_max_cents`, `quartos_min`…) ou `campos.<nome>`. */
  criterio: string | null;
  compativeis_sem_ele: number;
}

type FiltroDeCampo = { campo: CampoPersonalizado; valor: ValorDeCampo };

/**
 * A ordem em que se tenta afrouxar: o que a pessoa mais costuma aceitar mudar
 * primeiro (um detalhe, o preço, um quarto a menos) e a cidade por último.
 */
const ORDEM_DE_FLEXIBILIZAR = ["preco_max_cents", "quartos_min", "tipo", "preco_min_cents", "finalidade", "cidade"] as const;

function sugerirFlexibilizar(
  pedido: PedidoDeBusca,
  deCampo: readonly FiltroDeCampo[],
  compativeisCom: (p: PedidoDeBusca, d: FiltroDeCampo[]) => readonly Imovel[],
): SugestaoDeFlexibilizar {
  for (const f of deCampo) {
    const n = compativeisCom(pedido, deCampo.filter((x) => x !== f)).length;
    if (n > 0) return { criterio: `campos.${f.campo.nome}`, compativeis_sem_ele: n };
  }
  for (const chave of ORDEM_DE_FLEXIBILIZAR) {
    if (pedido[chave] === undefined) continue;
    const { [chave]: _retirado, ...semEle } = pedido;
    const n = compativeisCom(semEle, [...deCampo]).length;
    if (n > 0) return { criterio: chave, compativeis_sem_ele: n };
  }
  return { criterio: null, compativeis_sem_ele: 0 };
}

/** O valor do imóvel atende ao pedido no campo? Sem valor preenchido, não atende. */
function atendeCampo(campo: CampoPersonalizado, valor: ValorDeCampo | undefined, pedido: ValorDeCampo): boolean {
  if (valor === undefined) return false;
  if (campo.tipo === "numero") return typeof valor === "number" && Number(pedido) <= valor;
  if (campo.tipo === "lista") return nomeComparavel(String(valor)) === nomeComparavel(String(pedido));
  return valor === pedido;
}

/** O `Intl` separa "R$" do número com espaço inquebrável; no WhatsApp e na conferência, espaço comum. */
function dinheiro(cents: number, moeda: string): string {
  return formatCents(cents, moeda).replace(/ /g, " ");
}

/** A legenda da foto do imóvel; o resumo ao corretor (M06) usa a primeira linha. */
export function legendaDoImovel(
  i: Pick<Imovel, "tipo" | "quartos" | "bairro" | "cidade" | "preco_cents" | "moeda" | "link">,
): string {
  const partes = [ROTULO_DO_TIPO[i.tipo]];
  if (i.quartos !== null) partes.push(`${i.quartos} ${i.quartos === 1 ? "quarto" : "quartos"}`);
  partes.push(i.bairro ? `${i.bairro}, ${i.cidade}` : i.cidade);
  partes.push(dinheiro(i.preco_cents, i.moeda));
  const linha = partes.join(" · ");
  return i.link ? `${linha}\n${i.link}` : linha;
}

export function buscarImoveis(
  imoveis: readonly Imovel[],
  campos: readonly CampoPersonalizado[],
  pedido: PedidoDeBusca,
): ResultadoDaBusca {
  const pesquisaveis = new Map(
    campos.filter((c) => c.usar_na_busca && c.tipo !== "texto").map((c) => [nomeComparavel(c.nome), c]),
  );
  const filtrosDeCampo: Array<{ campo: CampoPersonalizado; valor: ValorDeCampo }> = [];
  const criterios_ignorados: string[] = [];
  for (const [nome, valor] of Object.entries(pedido.campos ?? {})) {
    const campo = pesquisaveis.get(nomeComparavel(nome));
    if (campo) filtrosDeCampo.push({ campo, valor });
    else criterios_ignorados.push(nome);
  }

  const compativeisCom = (p: PedidoDeBusca, deCampo: typeof filtrosDeCampo) =>
    filtrarImoveis(imoveis, {
      status: "disponivel",
      ...(p.cidade ? { cidade: p.cidade } : {}),
      ...(p.finalidade ? { finalidade: p.finalidade } : {}),
      ...(p.preco_min_cents !== undefined ? { precoMinCents: p.preco_min_cents } : {}),
      ...(p.preco_max_cents !== undefined ? { precoMaxCents: p.preco_max_cents } : {}),
      ...(p.quartos_min !== undefined ? { quartosMin: p.quartos_min } : {}),
    })
      .filter((i) => !p.tipo || i.tipo === p.tipo)
      .filter((i) => deCampo.every(({ campo, valor }) => atendeCampo(campo, i.campos[campo.id], valor)));

  const compativeis = compativeisCom(pedido, filtrosDeCampo);
  const escolhidos = [...compativeis].sort((a, b) => a.preco_cents - b.preco_cents).slice(0, TETO_DA_BUSCA);

  return {
    total_compativeis: compativeis.length,
    criterios_ignorados,
    ...(compativeis.length === 0 ? { sugestao: sugerirFlexibilizar(pedido, filtrosDeCampo, compativeisCom) } : {}),
    imoveis: escolhidos.map((i) => ({
      codigo: i.codigo,
      tipo: i.tipo,
      preco_cents: i.preco_cents,
      moeda: i.moeda,
      quartos: i.quartos,
      bairro: i.bairro,
      cidade: i.cidade,
      link: i.link,
      legenda: legendaDoImovel(i),
    })),
  };
}
