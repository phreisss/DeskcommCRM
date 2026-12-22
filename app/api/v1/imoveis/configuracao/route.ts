/**
 * PUT /api/v1/imoveis/configuracao — `{ corretor_cadastra?, canal_do_resumo_id?,
 * repasse_ligado?, prazo_do_ok_minutos?, aviso_imovel_novo_ligado?,
 * aviso_imovel_novo_prazo_dias? }`: libera ou não o corretor (`agent`)
 * para cadastrar e editar imóveis (ticket M02), escolhe o número que manda o
 * resumo ao corretor (ticket M06) e liga o repasse sem o "ok" do corretor, com o
 * prazo (ticket M07), e liga o aviso de imóvel novo aos leads antigos, com o
 * prazo em dias que faz um lead aberto contar como antigo (ticket M08).
 *
 * Só o gestor muda (`manager`+). Grava pela SESSÃO: a RLS de
 * `imobiliario_configuracoes` exige o mesmo degrau — a rota cobra antes por
 * clareza da mensagem, não como segunda régua.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { portaDoImovel } from "@/lib/imoveis/portao";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Cada campo é opcional e só o que veio é gravado: a tela muda um de cada vez,
 * e o clique no seletor do número não pode desligar a permissão do corretor.
 *
 * `canal_do_resumo_id` (M06): o número que manda o resumo ao corretor. `null`
 * é o padrão — o mesmo número da conversa do cliente. Número de outra
 * organização é recusado pelo gatilho do banco (23514), não por esta rota.
 */
const corpoSchema = z
  .object({
    corretor_cadastra: z.boolean().optional(),
    canal_do_resumo_id: z.string().uuid().nullable().optional(),
    // M07: o repasse sem o "ok" do corretor e o prazo, em minutos de horário
    // comercial. A faixa é a mesma do CHECK do banco (5 a 240).
    repasse_ligado: z.boolean().optional(),
    prazo_do_ok_minutos: z.number().int().min(5).max(240).optional(),
    // M08: o aviso de imóvel novo e o prazo, em dias sem conversa, para um lead
    // aberto contar como antigo. A faixa é a do CHECK do banco (7 a 365).
    aviso_imovel_novo_ligado: z.boolean().optional(),
    aviso_imovel_novo_prazo_dias: z.number().int().min(7).max(365).optional(),
  })
  .refine((c) => Object.values(c).some((v) => v !== undefined));

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoImovel("manager", requestId);
  if (!porta.ok) return porta.response;

  const lido = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", porta.t("Dados inválidos."), 422, { requestId });
  }

  const mudancas: Record<string, unknown> = {};
  if (lido.data.corretor_cadastra !== undefined) mudancas.corretor_cadastra = lido.data.corretor_cadastra;
  if (lido.data.canal_do_resumo_id !== undefined) mudancas.canal_do_resumo_id = lido.data.canal_do_resumo_id;
  if (lido.data.repasse_ligado !== undefined) mudancas.repasse_ligado = lido.data.repasse_ligado;
  if (lido.data.prazo_do_ok_minutos !== undefined) mudancas.prazo_do_ok_minutos = lido.data.prazo_do_ok_minutos;
  if (lido.data.aviso_imovel_novo_ligado !== undefined) mudancas.aviso_imovel_novo_ligado = lido.data.aviso_imovel_novo_ligado;
  if (lido.data.aviso_imovel_novo_prazo_dias !== undefined) {
    mudancas.aviso_imovel_novo_prazo_dias = lido.data.aviso_imovel_novo_prazo_dias;
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("imobiliario_configuracoes")
    .upsert(
      { organization_id: porta.orgId, ...mudancas, updated_at: new Date().toISOString() },
      { onConflict: "organization_id" },
    )
    .select(
      "corretor_cadastra, canal_do_resumo_id, repasse_ligado, prazo_do_ok_minutos, aviso_imovel_novo_ligado, aviso_imovel_novo_prazo_dias",
    )
    .single();
  if (error?.code === "23514") {
    return fail("validation_failed", porta.t("Esse número não é desta empresa."), 422, { requestId });
  }
  if (error || !data)
    return fail("internal_error", "Erro ao salvar a configuração.", 500, { requestId });

  await audit({
    organizationId: porta.orgId,
    actorUserId: porta.userId,
    action: "imobiliario.configuracao_updated",
    resourceType: "imobiliario_configuracoes",
    resourceId: porta.orgId,
    metadata: mudancas,
    requestId,
  });

  return ok(data, { requestId });
}
