/**
 * A LIA BUSCA IMÓVEIS — `crm_buscar_imoveis` (ticket M05 de docs/imobiliario/tickets.md).
 *
 * O modelo transforma o que o cliente disse ("casa em Gravataí até 400 mil com
 * 3 quartos") em filtros ESTRUTURADOS ao preencher esta chamada; a regra de quem
 * casa com quem é pura e mora em `lib/imoveis/busca-da-lia.ts`. Aqui só se lê o
 * banco, se aplica a regra e se grava a busca no lead.
 *
 * ─── O que a ferramenta garante ─────────────────────────────────────────────
 *
 * - Só imóvel `disponivel` da PRÓPRIA imobiliária: a organização vem de
 *   `ctx.organizationId` (token/sessão), NUNCA do input — service role passa por
 *   cima da RLS, então TODA consulta filtra `organization_id` à mão.
 * - No máximo 3, cada um com a legenda pronta e o `codigo` que o `send_message`
 *   recebe em `produto_codigo`: é esse caminho que manda a FOTO (o imóvel é um
 *   item de `catalog_products`, M02) e etiqueta o negócio com o imóvel enviado.
 * - Sem resultado: `sugestao` diz qual critério afrouxar, sem citar imóvel.
 * - A busca (critérios + códigos oferecidos) vai para `imoveis_buscas`, no
 *   contato do turno e no negócio aberto dele quando há um só. M06 e M08 leem
 *   dali. Gravar é best-effort: uma falha aqui não tira a resposta do cliente.
 * - Módulo imobiliário desligado: recusa com motivo, antes de ler as tabelas do
 *   módulo — que nem existem numa instalação sem ele.
 *
 * Leitura em três consultas simples (detalhe, item, valores) em vez do embed de
 * `lib/imoveis/servidor.ts`: aquele módulo é `server-only` (rota e tela do Next),
 * e esta ferramenta roda também no worker do agente.
 */
import { z } from "zod";

import { FINALIDADES, TIPOS_DE_IMOVEL, type Finalidade, type StatusDoImovel, type TipoDeImovel } from "@/lib/imoveis/cadastro";
import type { CampoPersonalizado, ValorDeCampo } from "@/lib/imoveis/campos";
import { buscarImoveis, type PedidoDeBusca } from "@/lib/imoveis/busca-da-lia";
import type { Imovel } from "@/lib/imoveis/servidor";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { logger } from "@/lib/logger";

import type { McpContext, McpToolDefinition } from "../types";

const DESLIGADO = { error: "O módulo imobiliário está desligado nesta instalação." } as const;

/** Uma imobiliária cabe em memória; o mesmo teto da lista do painel (M02). */
const TETO_DE_IMOVEIS = 1000;
const TETO_DE_CAMPOS = 50;

const valorDeCampo = z.union([z.boolean(), z.number().finite(), z.string().trim().min(1).max(60)]);

const inputShape = {
  cidade: z.string().trim().min(1).max(120).optional(),
  finalidade: z.enum(FINALIDADES).optional(),
  tipo: z.enum(TIPOS_DE_IMOVEL).optional(),
  preco_min_cents: z.number().int().min(0).optional().describe("Em centavos: 200 mil = 20000000."),
  preco_max_cents: z.number().int().min(0).optional().describe("Em centavos: até 400 mil = 40000000."),
  quartos_min: z.number().int().min(0).max(20).optional(),
  campos: z
    .record(z.string().trim().min(1).max(60), valorDeCampo)
    .refine((c) => Object.keys(c).length <= 10, "no máximo 10 campos")
    .optional()
    .describe('Outras características, pelo nome: {"piscina": true, "andar": 5}.'),
};

type Entrada = { [K in keyof typeof inputShape]: z.infer<(typeof inputShape)[K]> };

const ORIENTACAO =
  "Apresente SÓ os imóveis desta lista, um por mensagem, com o send_message levando o `codigo` em " +
  "`produto_codigo` e a `legenda` como texto — é assim que a foto vai junto. Nunca cite preço, bairro, " +
  "endereço, link ou imóvel que não esteja aqui, nem de memória. Se a lista vier vazia, NÃO cite imóvel " +
  "nenhum: proponha afrouxar o critério de `sugestao` (ou pergunte o que a pessoa aceita mudar, quando " +
  "`sugestao.criterio` for null). Se houver `criterios_ignorados`, não afirme que o imóvel tem essas " +
  "características: diga que o corretor confirma.";

interface LinhaDoDetalhe {
  product_id: string;
  finalidade: Finalidade;
  tipo: TipoDeImovel;
  cidade: string;
  bairro: string | null;
  condominio_cents: number | string | null;
  quartos: number | null;
  suites: number | null;
  vagas: number | null;
  area_m2: number | string | null;
  link: string | null;
  status: StatusDoImovel;
  updated_at: string;
}

interface LinhaDoItem {
  id: string;
  codigo: string;
  nome: string;
  preco_cents: number | string;
  moeda: string;
  fotos: string[] | null;
}

interface LinhaDoValor {
  product_id: string;
  campo_id: string;
  valor_bool: boolean | null;
  valor_numero: number | string | null;
  valor_texto: string | null;
}

const numeroOuNulo = (v: number | string | null) => (v === null ? null : Number(v));

/** Os imóveis DISPONÍVEIS da organização, com os valores dos campos personalizados. */
async function lerDisponiveis(ctx: McpContext): Promise<Imovel[]> {
  const org = ctx.organizationId;
  const detalhes = await ctx.supabase
    .from("imoveis_detalhes")
    .select("product_id, finalidade, tipo, cidade, bairro, condominio_cents, quartos, suites, vagas, area_m2, link, status, updated_at")
    .eq("organization_id", org)
    .eq("status", "disponivel")
    .limit(TETO_DE_IMOVEIS);
  if (detalhes.error) throw new Error(`buscar_imoveis_falhou: ${detalhes.error.message}`);
  const linhas = (detalhes.data ?? []) as LinhaDoDetalhe[];
  if (linhas.length === 0) return [];
  const ids = linhas.map((d) => d.product_id);

  // `ativo` acompanha o status (fn_imobiliario_mudar_status, M02): conferir os dois
  // fecha a porta para um item desligado direto no catálogo.
  const itens = await ctx.supabase
    .from("catalog_products")
    .select("id, codigo, nome, preco_cents, moeda, fotos")
    .eq("organization_id", org)
    .eq("ativo", true)
    .in("id", ids);
  if (itens.error) throw new Error(`buscar_imoveis_falhou: ${itens.error.message}`);
  const itemPorId = new Map(((itens.data ?? []) as LinhaDoItem[]).map((i) => [i.id, i]));

  const valores = await ctx.supabase
    .from("imoveis_valores")
    .select("product_id, campo_id, valor_bool, valor_numero, valor_texto")
    .eq("organization_id", org)
    .in("product_id", ids);
  if (valores.error) throw new Error(`buscar_imoveis_falhou: ${valores.error.message}`);
  const camposPorImovel = new Map<string, Record<string, ValorDeCampo>>();
  for (const v of (valores.data ?? []) as LinhaDoValor[]) {
    const valor = v.valor_bool ?? (v.valor_numero !== null ? Number(v.valor_numero) : v.valor_texto);
    if (valor === null) continue;
    const doImovel = camposPorImovel.get(v.product_id) ?? {};
    doImovel[v.campo_id] = valor;
    camposPorImovel.set(v.product_id, doImovel);
  }

  return linhas.flatMap((d) => {
    const item = itemPorId.get(d.product_id);
    if (!item) return [];
    return [
      {
        id: d.product_id,
        codigo: item.codigo,
        nome: item.nome,
        descricao: null,
        preco_cents: Number(item.preco_cents),
        moeda: item.moeda,
        fotos: item.fotos ?? [],
        finalidade: d.finalidade,
        tipo: d.tipo,
        cidade: d.cidade,
        bairro: d.bairro,
        condominio_cents: numeroOuNulo(d.condominio_cents),
        quartos: d.quartos,
        suites: d.suites,
        vagas: d.vagas,
        area_m2: numeroOuNulo(d.area_m2),
        link: d.link,
        status: d.status,
        updated_at: d.updated_at,
        campos: camposPorImovel.get(d.product_id) ?? {},
      },
    ];
  });
}

async function lerCamposDaBusca(ctx: McpContext): Promise<CampoPersonalizado[]> {
  const { data, error } = await ctx.supabase
    .from("imoveis_campos")
    .select("id, nome, tipo, opcoes, usar_na_busca, posicao")
    .eq("organization_id", ctx.organizationId)
    .order("posicao", { ascending: true })
    .limit(TETO_DE_CAMPOS);
  if (error) throw new Error(`buscar_imoveis_falhou: ${error.message}`);
  return (data ?? []) as CampoPersonalizado[];
}

/** O negócio aberto do contato, quando há um só sem ambiguidade (mesma regra do resto do motor). */
async function negocioDoContato(ctx: McpContext, contato: string): Promise<string | null> {
  const { data, error } = await ctx.supabase
    .from("crm_leads")
    .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contato)
    .eq("status", "open")
    .limit(20);
  if (error) return null;
  const r = resolveActiveLeadForContact((data ?? []) as LeadCandidate[]);
  return r.routed ? r.leadId : null;
}

async function gravarBusca(ctx: McpContext, criterios: Entrada, codigos: string[]): Promise<boolean> {
  const contato = ctx.contatoDoTurno;
  if (!contato) return false;
  try {
    const lead = await negocioDoContato(ctx, contato);
    const { error } = await ctx.supabase.from("imoveis_buscas").insert({
      organization_id: ctx.organizationId,
      contact_id: contato,
      lead_id: lead,
      criterios,
      codigos_oferecidos: codigos,
    });
    if (error) throw new Error(error.message);
    return true;
  } catch (erro) {
    logger.warn("[imoveis] busca da Lia não foi gravada no lead", {
      organization_id: ctx.organizationId,
      detalhe: (erro instanceof Error ? erro.message : String(erro)).slice(0, 200),
    });
    return false;
  }
}

/** Só as chaves que vieram: `undefined` não vai para o `jsonb` dos critérios. */
function semVazios(entrada: Entrada): Entrada {
  return Object.fromEntries(Object.entries(entrada).filter(([, v]) => v !== undefined)) as Entrada;
}

export const crmBuscarImoveis: McpToolDefinition<typeof inputShape> = {
  name: "crm_buscar_imoveis",
  description:
    "Busca imóveis disponíveis da imobiliária pelo que o cliente pediu e devolve até 3, com `codigo` e " +
    "`legenda`. Use SEMPRE que ele descrever o imóvel que procura; nunca cite imóvel, preço ou endereço de " +
    "memória. Preencha só o que ele disse. Siga a `orientacao` da resposta.",
  inputSchema: inputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    if (!(await moduloLigado(ctx.supabase, "imobiliario", ctx.organizationId))) return DESLIGADO;

    const criterios = semVazios(input as Entrada);
    const [imoveis, campos] = await Promise.all([lerDisponiveis(ctx), lerCamposDaBusca(ctx)]);
    const resultado = buscarImoveis(imoveis, campos, criterios as PedidoDeBusca);

    const busca_gravada = await gravarBusca(
      ctx,
      criterios,
      resultado.imoveis.map((i) => i.codigo),
    );

    return { ...resultado, busca_gravada, orientacao: ORIENTACAO };
  },
};

/** Para o agregador (`./index.ts`). Fora do catálogo quando o módulo está desligado. */
export const imoveisTools = [crmBuscarImoveis] as const;
