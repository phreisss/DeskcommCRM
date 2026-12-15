/**
 * O FORMULÁRIO DO IMÓVEL (M02) — o que a pessoa digitou (texto, reais com
 * vírgula) vira o corpo da API (centavos, números). Puro.
 *
 * A validação é a MESMA `imovelSchema` da rota: a tela mostra embaixo de cada
 * campo a mensagem que a API daria, sem ida ao servidor.
 */
import { imovelSchema, mensagensDoCadastro, type ImovelDoCadastro } from "@/lib/imoveis/cadastro";
import type { ValorDeCampo } from "@/lib/imoveis/campos";
import { parseReaisToCents } from "@/lib/money";

export interface RascunhoDoImovel {
  codigo: string;
  nome: string;
  descricao: string;
  preco: string;
  condominio: string;
  finalidade: string;
  tipo: string;
  cidade: string;
  bairro: string;
  quartos: string;
  suites: string;
  vagas: string;
  area: string;
  link: string;
  status: string;
  /**
   * M03: os valores GRAVADOS dos campos personalizados, pelo id do campo. O
   * formulário os converte para o que a pessoa edita (`rascunhoDosValores`),
   * porque isso depende da definição de cada campo.
   */
  campos?: Record<string, ValorDeCampo>;
}

/** Os campos de texto do rascunho — os que viram `<input>` com `value` string. */
export type CampoDoRascunho = Exclude<keyof RascunhoDoImovel, "campos">;

export const RASCUNHO_VAZIO: RascunhoDoImovel = {
  codigo: "",
  nome: "",
  descricao: "",
  preco: "",
  condominio: "",
  finalidade: "",
  tipo: "",
  cidade: "",
  bairro: "",
  quartos: "",
  suites: "",
  vagas: "",
  area: "",
  link: "",
  status: "disponivel",
};

const MSG_PRECO = "Escreva o preço assim: 450.000,00";
const MSG_CONDOMINIO = "Escreva o condomínio assim: 380,00";

/** "" → ausente; texto → número (aceita vírgula decimal); lixo → NaN, que o schema recusa. */
function numero(texto: string): number | undefined {
  const limpo = texto.trim().replace(/\./g, "").replace(",", ".");
  if (limpo === "") return undefined;
  return Number(limpo);
}

export function corpoDoRascunho(
  r: RascunhoDoImovel,
): { ok: true; corpo: ImovelDoCadastro } | { ok: false; erros: Record<string, string> } {
  const erros: Record<string, string> = {};
  const preco = r.preco.trim() === "" ? undefined : parseReaisToCents(r.preco, "BRL");
  if (preco === null) erros.preco_cents = MSG_PRECO;
  const condominio =
    r.condominio.trim() === "" ? undefined : parseReaisToCents(r.condominio, "BRL");
  if (condominio === null) erros.condominio_cents = MSG_CONDOMINIO;

  const lido = imovelSchema.safeParse({
    codigo: r.codigo,
    nome: r.nome,
    descricao: r.descricao,
    preco_cents: preco ?? undefined,
    condominio_cents: condominio ?? undefined,
    finalidade: r.finalidade || undefined,
    tipo: r.tipo || undefined,
    cidade: r.cidade,
    bairro: r.bairro,
    quartos: numero(r.quartos),
    suites: numero(r.suites),
    vagas: numero(r.vagas),
    area_m2: numero(r.area),
    link: r.link,
    status: r.status || undefined,
  });
  if (!lido.success) {
    // A mensagem de formato do dinheiro vence a de "informe": a pessoa digitou algo.
    return { ok: false, erros: { ...mensagensDoCadastro(lido.error), ...erros } };
  }
  if (Object.keys(erros).length > 0) return { ok: false, erros };
  return { ok: true, corpo: lido.data };
}

const reais = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const texto = (v: number | null | undefined) =>
  v === null || v === undefined ? "" : String(v).replace(".", ",");

/** O imóvel gravado vira o rascunho da edição. */
export function rascunhoDoImovel(i: {
  codigo: string;
  nome: string;
  descricao: string | null;
  preco_cents: number;
  condominio_cents: number | null;
  finalidade: string;
  tipo: string;
  cidade: string;
  bairro: string | null;
  quartos: number | null;
  suites: number | null;
  vagas: number | null;
  area_m2: number | null;
  link: string | null;
  status: string;
  campos?: Record<string, ValorDeCampo>;
}): RascunhoDoImovel {
  return {
    codigo: i.codigo ?? "",
    nome: i.nome,
    descricao: i.descricao ?? "",
    preco: reais(i.preco_cents),
    condominio:
      i.condominio_cents === null || i.condominio_cents === undefined
        ? ""
        : reais(i.condominio_cents),
    finalidade: i.finalidade,
    tipo: i.tipo,
    cidade: i.cidade,
    bairro: i.bairro ?? "",
    quartos: texto(i.quartos),
    suites: texto(i.suites),
    vagas: texto(i.vagas),
    area: texto(i.area_m2),
    link: i.link ?? "",
    status: i.status,
    ...(i.campos ? { campos: i.campos } : {}),
  };
}
