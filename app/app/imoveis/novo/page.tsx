import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { cadastroLiberado, lerCampos } from "@/lib/imoveis/servidor";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { CaretLeft } from "@/lib/ui/icons";

import { FormularioDoImovel } from "../_formulario";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cadastrar imóvel" };

/**
 * CADASTRAR IMÓVEL (M02). Quem não pode cadastrar volta para a lista: o
 * formulário daria em recusa do banco no fim, depois de tudo digitado.
 */
export default async function NovoImovelPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!(await moduloLigado(createAdminClient(), "imobiliario"))) notFound();
  if (!(await cadastroLiberado(org.orgId, user.id))) redirect("/app/imoveis");

  const t = (texto: string) => traduzir(texto, user.idioma);
  const lidos = await lerCampos(await createClient(), org.orgId);
  if (!lidos.ok) throw new Error(`Não consegui ler os campos (${lidos.codigo ?? "sem código"}).`);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div>
        <Link
          href="/app/imoveis"
          className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text"
        >
          <CaretLeft aria-hidden className="size-3.5" />
          {t("Imóveis")}
        </Link>
        <h1 className="mt-2 text-xl font-semibold">{t("Cadastrar imóvel")}</h1>
        <p className="text-sm text-text-muted">
          {t("Preencha o básico agora. As fotos entram na próxima tela.")}
        </p>
      </div>
      <FormularioDoImovel campos={lidos.campos} />
    </div>
  );
}
