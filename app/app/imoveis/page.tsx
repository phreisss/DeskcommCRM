import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { filtrarImoveis, lerFiltros } from "@/lib/imoveis/filtros";
import { assinarFotos, cadastroLiberado, lerImoveis } from "@/lib/imoveis/servidor";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { Plus, SlidersHorizontal, Table } from "@/lib/ui/icons";

import { FiltrosDaLista } from "./_filtros";
import { ListaDeImoveis } from "./_lista";
import { PermissaoDoCorretor } from "./_permissao";
import { NumeroDoResumo, type NumeroOferecido } from "./_numero-do-resumo";
import { AvisoDeImovelNovo } from "./_aviso-de-imovel-novo";
import { RepasseDoCorretor } from "./_repasse";
import { listSelectableChannels } from "@/lib/channels/selectable";
import { ImoveisVazio } from "./_vazio";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Imóveis" };

/**
 * IMÓVEIS — módulo opcional `imobiliario` (fork, M01 a porta, M02 a lista).
 *
 * Sem o módulo instalado a tela não existe (404), como as telas irmãs de módulo.
 *
 * Quem cadastra é o banco que diz (`fn_imobiliario_pode_cadastrar`): gestor, ou
 * corretor com a permissão ligada. Esconder o botão é cortesia; quem recusa é o
 * banco. O interruptor da permissão só aparece para o gestor (`manager`+).
 */
export default async function ImoveisPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "imobiliario"))) notFound();

  const t = (texto: string) => traduzir(texto, user.idioma);
  const gestor = ROLE_RANK[org.role] >= ROLE_RANK.manager;
  const podeCadastrar = await cadastroLiberado(org.orgId, user.id);

  const supabase = await createClient();
  const lidos = await lerImoveis(supabase, org.orgId);
  // Erro do banco não vira "nenhum imóvel": a tela de erro do app diz que algo falhou.
  if (!lidos.ok) throw new Error(`Não consegui ler os imóveis (${lidos.codigo ?? "sem código"}).`);

  const parametros = new URLSearchParams();
  for (const [chave, valor] of Object.entries((await searchParams) ?? {})) {
    if (typeof valor === "string") parametros.set(chave, valor);
  }
  const filtros = lerFiltros(parametros);
  const visiveis = filtrarImoveis(lidos.imoveis, filtros);
  const urls = await assinarFotos(org.orgId, visiveis);

  let corretorCadastra = false;
  let canalDoResumo: string | null = null;
  let repasseLigado = false;
  let prazoDoOk = 15;
  let avisoLigado = false;
  let prazoDoAviso = 30;
  let numeros: NumeroOferecido[] = [];
  if (gestor) {
    const { data } = await supabase
      .from("imobiliario_configuracoes")
      .select(
        "corretor_cadastra, canal_do_resumo_id, repasse_ligado, prazo_do_ok_minutos, aviso_imovel_novo_ligado, aviso_imovel_novo_prazo_dias",
      )
      .eq("organization_id", org.orgId)
      .maybeSingle();
    const config = data as {
      corretor_cadastra?: boolean;
      canal_do_resumo_id?: string | null;
      repasse_ligado?: boolean;
      prazo_do_ok_minutos?: number;
      aviso_imovel_novo_ligado?: boolean;
      aviso_imovel_novo_prazo_dias?: number;
    } | null;
    corretorCadastra = config?.corretor_cadastra === true;
    canalDoResumo = config?.canal_do_resumo_id ?? null;
    // M07: sem linha de configuração, vale o padrão do banco (desligado, 15 min).
    repasseLigado = config?.repasse_ligado === true;
    prazoDoOk = config?.prazo_do_ok_minutos ?? 15;
    // M08: sem linha de configuração, vale o padrão do banco (desligado, 30 dias).
    avisoLigado = config?.aviso_imovel_novo_ligado === true;
    prazoDoAviso = config?.aviso_imovel_novo_prazo_dias ?? 30;
    // Só números que mandam texto livre: o resumo não cabe num modelo aprovado.
    // Falhar a leitura dos números não derruba a tela de imóveis: o seletor some.
    numeros = await listSelectableChannels(supabase, org.orgId)
      .then((canais) =>
        canais
          .filter((c) => c.aceitaMensagemLivre || c.id === canalDoResumo)
          .map((c) => ({ id: c.id, nome: c.display_name ?? c.phone_number ?? t("Número sem nome") })),
      )
      .catch(() => []);
  }
  // Com um número só não há o que escolher — a menos que já haja um salvo.
  const mostraNumeroDoResumo = numeros.length >= 2 || canalDoResumo !== null;

  const total = lidos.imoveis.length;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">{t("Imóveis")}</h1>
          <p className="text-sm text-text-muted">
            {t("Os imóveis que a imobiliária tem para vender ou alugar.")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* M03: a porta da tela de campos — só do gestor, como a própria tela. */}
          {gestor ? (
            <Button asChild variant="outline" data-testid="campos-dos-imoveis">
              <Link href="/app/imoveis/campos">
                <SlidersHorizontal aria-hidden className="size-4" />
                {t("Campos")}
              </Link>
            </Button>
          ) : null}
          {/* M04: importar e baixar a planilha — só do gestor, como a rota. Aparece
              também com a lista vazia: é o jeito rápido de começar. */}
          {gestor ? (
            <Button asChild variant="outline" data-testid="planilha-dos-imoveis">
              <Link href="/app/imoveis/planilha">
                <Table aria-hidden className="size-4" />
                {t("Planilha")}
              </Link>
            </Button>
          ) : null}
          {podeCadastrar && total > 0 ? (
            <Button asChild data-testid="cadastrar-imovel">
              <Link href="/app/imoveis/novo">
                <Plus aria-hidden className="size-4" />
                {t("Cadastrar imóvel")}
              </Link>
            </Button>
          ) : null}
        </div>
      </header>

      {gestor ? (
        <div className="flex flex-col gap-2">
          <PermissaoDoCorretor ligada={corretorCadastra} />
          {mostraNumeroDoResumo ? <NumeroDoResumo numeros={numeros} atual={canalDoResumo} /> : null}
          <RepasseDoCorretor ligado={repasseLigado} prazo={prazoDoOk} />
          <AvisoDeImovelNovo ligado={avisoLigado} prazo={prazoDoAviso} />
        </div>
      ) : null}

      {total === 0 ? (
        <ImoveisVazio podeCadastrar={podeCadastrar} />
      ) : (
        <>
          <FiltrosDaLista atuais={filtros} />
          <p className="text-sm text-text-muted tabular-nums" aria-live="polite">
            {visiveis.length === total
              ? `${total} ${t(total === 1 ? "imóvel" : "imóveis")}`
              : `${visiveis.length} ${t("de")} ${total} ${t(total === 1 ? "imóvel" : "imóveis")}`}
          </p>
          {visiveis.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
              <p className="font-medium">{t("Nenhum imóvel com esses filtros")}</p>
              <p className="mt-1 text-sm text-text-muted">
                {t("Tire um filtro ou aumente a faixa de preço.")}{" "}
                <Link href="/app/imoveis" className="text-accent underline underline-offset-4">
                  {t("Ver todos")}
                </Link>
              </p>
            </div>
          ) : (
            <ListaDeImoveis imoveis={visiveis} urls={urls} />
          )}
        </>
      )}
    </div>
  );
}
