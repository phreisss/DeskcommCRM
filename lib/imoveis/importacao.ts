import "server-only";

/**
 * A IMPORTAÇÃO DE IMÓVEIS POR PLANILHA (ticket M04) — do arquivo ao banco.
 *
 * A rota (`app/api/v1/imoveis/importar`) resolve quem é o ator e de qual
 * organização, pela sessão; isto aqui recebe os dois prontos e o arquivo.
 *
 * ─── Cada linha passa pela mesma porta do cadastro pela tela ────────────────
 *
 * Gravar é `fn_imobiliario_salvar`, uma linha por vez: item, detalhe e campos
 * personalizados na mesma transação, e a permissão do ator conferida no banco.
 * Uma linha recusada pelo banco não derruba as outras — vira erro da linha.
 *
 * ─── Reenviar ATUALIZA ──────────────────────────────────────────────────────
 *
 * A linha casa com o imóvel já cadastrado pelo código, sem diferenciar
 * maiúscula ("grv-01" atualiza "GRV-01", como no catálogo, `chaveDoCodigo`). O
 * imóvel que já existe parte do que está gravado (`cadastroDaLinha`), porque a
 * função do banco regrava o imóvel inteiro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { chaveDoCodigo } from "@/lib/catalogo/planilha";
import { cadastroDaLinha, lerPlanilhaDeImoveis, type ErroDaLinha } from "@/lib/imoveis/planilha";
import {
  achatarImovel,
  lerCampos,
  separarCadastro,
  type Imovel,
  type LinhaDoBanco,
  type ValorDoBanco,
} from "@/lib/imoveis/servidor";
import { parseImportFile } from "@/lib/planilha/ler-arquivo";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

/** O imóvel sem os valores dos campos, que são lidos à parte (ver `lerExistentes`). */
const COLUNAS_SEM_VALORES =
  "product_id, finalidade, tipo, cidade, bairro, condominio_cents, quartos, suites, vagas, area_m2, link, status, updated_at, " +
  "catalog_products!inner(codigo, nome, descricao, preco_cents, moeda, fotos)";

/** O teto de linhas de uma resposta do PostgREST (`max_rows`). */
const PAGINA = 1000;

/**
 * Imóveis por consulta de valores: até 50 campos cada, a resposta fica abaixo
 * do teto de linhas do PostgREST e nenhum valor é cortado em silêncio.
 */
const LOTE_DE_VALORES = 15;

/** O registro guarda as primeiras linhas recusadas; o resultado completo vai na resposta. */
const ERROS_NO_REGISTRO = 100;

export interface ResultadoDaImportacao {
  importacao_id: string | null;
  total_linhas: number;
  criados: number;
  atualizados: number;
  erros: ErroDaLinha[];
  colunas_ignoradas: string[];
}

export type Importacao =
  | { ok: true; resultado: ResultadoDaImportacao }
  | { ok: false; status: 422 | 500; codigo: "validation_failed" | "internal_error"; mensagem: string };

/**
 * Todos os imóveis da organização, paginados pela chave (o `range` do
 * PostgREST corta no `max_rows` da instalação; a chave não).
 */
async function lerExistentes(db: SupabaseClient, orgId: string): Promise<LinhaDoBanco[] | null> {
  const linhas: LinhaDoBanco[] = [];
  let ultimo: string | null = null;
  for (;;) {
    let q = db.from("imoveis_detalhes").select(COLUNAS_SEM_VALORES).eq("organization_id", orgId);
    if (ultimo) q = q.gt("product_id", ultimo);
    const { data, error } = await q.order("product_id", { ascending: true }).limit(PAGINA);
    if (error) return null;
    const pagina = (data ?? []) as unknown as LinhaDoBanco[];
    linhas.push(...pagina);
    if (pagina.length < PAGINA) return linhas;
    ultimo = pagina[pagina.length - 1]!.product_id;
  }
}

/** Os valores dos campos personalizados, só dos imóveis que a planilha vai atualizar. */
async function lerValores(
  db: SupabaseClient,
  orgId: string,
  ids: readonly string[],
): Promise<Map<string, ValorDoBanco[]> | null> {
  const porImovel = new Map<string, ValorDoBanco[]>();
  for (let i = 0; i < ids.length; i += LOTE_DE_VALORES) {
    const { data, error } = await db
      .from("imoveis_valores")
      .select("product_id, campo_id, valor_bool, valor_numero, valor_texto")
      .eq("organization_id", orgId)
      .in("product_id", ids.slice(i, i + LOTE_DE_VALORES));
    if (error) return null;
    for (const v of (data ?? []) as Array<ValorDoBanco & { product_id: string }>) {
      porImovel.set(v.product_id, [...(porImovel.get(v.product_id) ?? []), v]);
    }
  }
  return porImovel;
}

/** A recusa do banco, na frase da linha. O que não está aqui sai como o banco disse. */
function motivoDoBanco(error: { code?: string; message?: string }): string {
  if (error.code === "23505") return "já existe um imóvel ou produto com esse código";
  if (error.code === "42501") return "sem permissão para cadastrar imóveis";
  if (error.code === "22023") return "um campo personalizado foi apagado; baixe a planilha de novo";
  if (error.code === "23514" && (error.message ?? "").includes("imovel_valor_fora_da_lista")) {
    return "um campo de lista tem um valor que não está entre as opções";
  }
  return error.message ?? "o banco recusou a linha";
}

export async function importarPlanilhaDeImoveis(
  db: SupabaseClient,
  entrada: { orgId: string; userId: string; nomeDoArquivo: string; bytes: ArrayBuffer },
): Promise<Importacao> {
  const { orgId, userId } = entrada;

  const arquivo = await parseImportFile(entrada.bytes, entrada.nomeDoArquivo);
  if (!arquivo.ok) return { ok: false, status: 422, codigo: "validation_failed", mensagem: arquivo.error };

  const campos = await lerCampos(db, orgId);
  if (!campos.ok) {
    return { ok: false, status: 500, codigo: "internal_error", mensagem: "Não consegui ler os campos dos imóveis." };
  }

  const lido = lerPlanilhaDeImoveis(arquivo.sheet, campos.campos);
  if ("erro" in lido) return { ok: false, status: 422, codigo: "validation_failed", mensagem: lido.erro };

  // Sem saber o que já está gravado, gravar criaria a duplicata que esta
  // leitura existe para impedir: nada é alterado.
  const existentes = await lerExistentes(db, orgId);
  const naoConferi = {
    ok: false as const,
    status: 500 as const,
    codigo: "internal_error" as const,
    mensagem: "Não consegui conferir os imóveis já cadastrados, então nada foi alterado. Tente de novo.",
  };
  if (!existentes) return naoConferi;
  const linhaPorChave = new Map(
    existentes.map((l) => [chaveDoCodigo(l.catalog_products?.codigo ?? ""), l] as const),
  );

  const aAtualizar = lido.imoveis.flatMap((l) => linhaPorChave.get(chaveDoCodigo(l.codigo))?.product_id ?? []);
  const valores = await lerValores(db, orgId, aAtualizar);
  if (!valores) return naoConferi;
  const imovelPorChave = new Map<string, Imovel>();
  for (const [chave, l] of linhaPorChave) {
    imovelPorChave.set(chave, achatarImovel({ ...l, imoveis_valores: valores.get(l.product_id) ?? [] }));
  }

  const erros: ErroDaLinha[] = [...lido.erros];
  let criados = 0;
  let atualizados = 0;
  for (const linha of lido.imoveis) {
    const existente = imovelPorChave.get(chaveDoCodigo(linha.codigo));
    const montado = cadastroDaLinha(linha, existente);
    if (!montado.ok) {
      erros.push({ linha: linha.linha, motivo: montado.motivo });
      continue;
    }
    // O código gravado fica como está: "grv-01" na planilha atualiza "GRV-01"
    // sem reescrever o código que o resto do sistema já conhece.
    const cadastro = existente ? { ...montado.cadastro, codigo: existente.codigo } : montado.cadastro;
    const { item, detalhe } = separarCadastro(cadastro);
    const { error } = await db.rpc("fn_imobiliario_salvar", {
      p_ator: userId,
      p_org: orgId,
      p_id: existente?.id ?? null,
      p_item: item,
      p_detalhe: detalhe,
    });
    if (error) {
      erros.push({ linha: linha.linha, motivo: motivoDoBanco(error) });
      continue;
    }
    if (existente) atualizados += 1;
    else criados += 1;
  }
  erros.sort((x, y) => x.linha - y.linha);

  const totalLinhas = lido.imoveis.length + lido.erros.length;
  const { data: registro } = await db
    .from("imoveis_importacoes")
    .insert({
      organization_id: orgId,
      enviado_por_user_id: userId,
      arquivo: entrada.nomeDoArquivo.trim().slice(0, 255) || "planilha",
      total_linhas: totalLinhas,
      criados,
      atualizados,
      com_erro: erros.length,
      erros: erros.slice(0, ERROS_NO_REGISTRO),
    })
    .select("id")
    .single();

  return {
    ok: true,
    resultado: {
      // Sem o registro a importação aconteceu do mesmo jeito: a resposta não
      // mente sobre o que foi gravado, só não tem o id para a lista.
      importacao_id: (registro as { id: string } | null)?.id ?? null,
      total_linhas: totalLinhas,
      criados,
      atualizados,
      erros,
      colunas_ignoradas: lido.colunasIgnoradas,
    },
  };
}

/** Quantas importações a tela mostra: as recentes, não o histórico inteiro (a auditoria guarda tudo). */
const ULTIMAS = 10;

export interface ImportacaoFeita {
  id: string;
  arquivo: string;
  /** O nome de quem enviou; `null` quando a pessoa saiu da equipe ou não tem nome. */
  enviado_por: string | null;
  total_linhas: number;
  criados: number;
  atualizados: number;
  com_erro: number;
  created_at: string;
}

/**
 * As últimas importações da imobiliária, para a lista da tela. `db` é o client
 * da SESSÃO (a RLS de `imoveis_importacoes` só deixa ler as da organização);
 * `admin` resolve o nome de quem enviou pela mesma porta de todo o app
 * (`nomesDosAtendentesCom`: uma consulta para todos os ids, só quem tem ou teve
 * vínculo com a organização ganha nome).
 */
export async function lerUltimasImportacoes(
  db: SupabaseClient,
  admin: SupabaseClient,
  orgId: string,
): Promise<{ ok: true; importacoes: ImportacaoFeita[] } | { ok: false }> {
  const { data, error } = await db
    .from("imoveis_importacoes")
    .select("id, arquivo, enviado_por_user_id, total_linhas, criados, atualizados, com_erro, created_at")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .limit(ULTIMAS);
  if (error) return { ok: false };

  const linhas = (data ?? []) as Array<Omit<ImportacaoFeita, "enviado_por"> & { enviado_por_user_id: string | null }>;
  const nomes = await nomesDosAtendentesCom(admin, orgId, linhas.map((l) => l.enviado_por_user_id));
  return {
    ok: true,
    importacoes: linhas.map(({ enviado_por_user_id, ...l }) => ({
      ...l,
      enviado_por: enviado_por_user_id ? (nomes.get(enviado_por_user_id) ?? null) : null,
    })),
  };
}
