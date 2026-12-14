import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

import { ImoveisVazio } from "./_vazio";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Imóveis" };

/**
 * IMÓVEIS — módulo opcional `imobiliario` (fork, ticket M01, migration 9718).
 *
 * Sem o módulo instalado a tela não existe (404), como as telas irmãs de módulo
 * (lista de espera, serviços). O M01 entrega a porta e o estado vazio; a lista,
 * o cadastro e os filtros chegam no M02.
 *
 * Quem cadastra é `manager` para cima — a mesma régua da RLS de
 * `imoveis_detalhes`. Esconder o botão do corretor é cortesia; quem recusa é o
 * banco.
 */
export default async function ImoveisPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!(await moduloLigado(createAdminClient(), "imobiliario"))) notFound();

  const t = (texto: string) => traduzir(texto, user.idioma);
  const podeCadastrar = (user.is_platform_admin && !user.support) || ROLE_RANK[org.role] >= ROLE_RANK.manager;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("Imóveis")}</h1>
        <p className="text-sm text-text-muted">
          {t("Os imóveis que a imobiliária tem para vender ou alugar.")}
        </p>
      </div>
      <ImoveisVazio podeCadastrar={podeCadastrar} />
    </div>
  );
}
