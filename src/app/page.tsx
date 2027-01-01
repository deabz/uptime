import { cookies } from "next/headers";
import { DashboardPreview, EmailSample, Faq, NightStrip, UptimeSample } from "@/components/landing";
import { LinkButton, Logo } from "@/components/ui";
import { BRAND, REPO_URL } from "@/lib/brand";
import { env } from "@/server/env";

const checks = [
  ["Websites", "Status code, response time, redirects, and the words you expect to see on the page."],
  ["APIs", "Any method, your own headers and body, and rules for what the JSON must contain."],
  ["Certificates", "Issuer, expiry and trust, with warnings at 30, 14, 7 and 1 days."],
  ["Ports", "Whether a database, mail or game server accepts a connection."],
  ["DNS", "Whether a record still points where it should."],
];
const features = [
  ["Nothing counts as down until it's checked again", "One failed request could be anyone's fault. We retry every 30 seconds and only call it an outage after three failures. Both numbers are yours to change."],
  ["Planned work stays out of your uptime", "Schedule maintenance and alerts stay quiet. The time shows on your charts and isn't counted as downtime."],
  ["A page for your customers", "Publish a status page with your name, colour and logo. It shows uptime, incidents and planned work, and never your private addresses."],
  ["Patterns, pointed out", "Sites that fail at the same hour, slow down against last week, or wobble without quite going down are listed in plain words."],
];
const faq: [string, string][] = [
  ["Does it keep checking when I close the page?", "Yes. Checks run on the server in a separate worker, so they carry on around the clock whether or not anyone has the site open."],
  ["How quickly will I know?", "With the default settings, a site is checked every 5 minutes, then retried twice 30 seconds apart. That puts an alert between about 1 and 6 minutes after the site goes down. Check every minute to cut that to about 2."],
  ["Which alerts can I use?", "Email, SMS, Discord, Slack, Telegram, browser notifications and your own webhook. Each one can be switched on for outages, recoveries and certificate warnings separately, and each monitor can use its own set."],
  ["Will I get the same alert over and over?", "No. You get one message when a site goes down and one when it comes back, however long it lasts."],
  ["What if the monitoring itself stops?", "The worker can report to an outside heartbeat service every minute. If those reports stop, that service alerts whoever runs the server, without relying on this one."],
];

export default async function Home() {
  const jar = await cookies();
  const signedIn = jar.has("session") || jar.has("__Host-session");
  const open = env().REGISTRATION_OPEN;
  const start = signedIn ? <LinkButton look="primary" size="lg" href="/dashboard">Open dashboard</LinkButton> : open ? <LinkButton look="primary" size="lg" href="/register">Monitor your first site</LinkButton> : <LinkButton look="primary" size="lg" href="/login">Log in</LinkButton>;
  return (
    <div className="overflow-x-clip">
      <header className="sticky top-0 z-30 border-b border-line bg-night/75 backdrop-blur-xl">
        <nav aria-label="Main" className="mx-auto flex h-16 max-w-6xl items-center gap-7 px-5">
          <Logo />
          <div className="flex gap-6 text-sm text-dim max-md:hidden"><a href="#checks" className="hover:text-ink">What it checks</a><a href="#alerts" className="hover:text-ink">Alerts</a><a href="#questions" className="hover:text-ink">Questions</a></div>
          <div className="ml-auto flex gap-2">{signedIn ? <LinkButton size="sm" href="/dashboard">Dashboard</LinkButton> : <><LinkButton look={open ? "ghost" : "plain"} size="sm" href="/login">Log in</LinkButton>{open && <LinkButton size="sm" href="/register">Sign up</LinkButton>}</>}</div>
        </nav>
      </header>

      <main>
        <section className="relative border-b border-line">
          <div className="sky" aria-hidden />
          <div className="relative mx-auto max-w-6xl px-5 pt-16 pb-10 sm:pt-24">
            <h1 className="display max-w-[15ch] text-[clamp(2.6rem,7.4vw,5.4rem)]">Go to sleep. We&rsquo;ll text if it breaks.</h1>
            <p className="mt-6 max-w-[52ch] text-lg text-dim">{BRAND} checks your websites every 5 minutes, all day and all night. When one goes down you get an email or a text. When it&rsquo;s back, you get another.</p>
            <div className="mt-8 flex flex-wrap gap-3">{start}<LinkButton size="lg" href="#how">See how it works</LinkButton></div>
            <div className="mt-6"><NightStrip /></div>
            <p className="mt-4 text-sm text-faint">An example day. Each bar is one check, and its height is the response time.</p>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 py-24"><h2 className="display mb-3 max-w-[20ch] text-4xl sm:text-5xl">Every site, and its last few hours</h2><p className="mb-10 max-w-[58ch] text-dim">The same strip sits on each monitor. A gap in the rhythm is easy to spot, and hovering shows the exact check.</p><DashboardPreview /></section>

        <section id="how" className="scroll-mt-20 border-y border-line bg-coal"><div className="mx-auto max-w-6xl px-5 py-24">
          <h2 className="display mb-12 text-4xl sm:text-5xl">From address to alert</h2>
          <ol className="grid gap-10 md:grid-cols-3">{[["Paste an address", "Give it a name and press add. The first check runs within seconds."], ["Say who to tell", "Confirm an email address or a mobile number with a code, or connect Discord, Slack or Telegram. Send a test to be sure."], ["Close the tab", "Checks run on our server, not in your browser. You'll only hear from us when something changes."]].map(([t, d], i) => (
            <li key={t} className="border-t-2 border-violet pt-5"><div className="num mb-6 text-5xl font-light text-dim">{i + 1}</div><h3 className="title text-xl">{t}</h3><p className="mt-2 text-dim">{d}</p></li>))}</ol>
        </div></section>

        <section id="checks" className="mx-auto grid max-w-6xl scroll-mt-20 gap-12 px-5 py-24 lg:grid-cols-[1fr_1.5fr]">
          <h2 className="display text-4xl sm:text-5xl">What it checks</h2>
          <dl className="divide-y divide-line">{checks.map(([t, d]) => <div key={t} className="grid gap-1 py-5 first:pt-0 sm:grid-cols-[10rem_1fr]"><dt className="title text-xl">{t}</dt><dd className="text-dim">{d}</dd></div>)}</dl>
        </section>

        <section id="alerts" className="scroll-mt-20 border-y border-line bg-coal"><div className="mx-auto grid max-w-6xl items-center gap-12 px-5 py-24 lg:grid-cols-2">
          <div><h2 className="display text-4xl sm:text-5xl">An alert you can act on half asleep</h2><p className="mt-5 max-w-[54ch] text-dim">Which site, since when, and what the server said. The email links straight to the incident. The text fits on a lock screen.</p><p className="mt-4 max-w-[54ch] text-dim">If a provider turns a message away, we retry and show you the reason. We never mark an alert as sent when it wasn&rsquo;t.</p></div>
          <EmailSample />
        </div></section>

        <section className="mx-auto max-w-6xl px-5 py-24">
          <h2 className="display max-w-[18ch] text-4xl sm:text-5xl">The long view</h2>
          <p className="mt-4 mb-10 max-w-[58ch] text-dim">Uptime over a day, a week, a month, a quarter and a year, worked out from seconds up and seconds down.</p>
          <div className="rounded-2xl border border-line bg-coal p-5 sm:p-7"><div className="mb-4 flex justify-between"><span className="font-semibold">Shop</span><span className="text-sm text-dim">Sample data</span></div><UptimeSample /></div>
          <div className="mt-16 grid gap-x-14 gap-y-10 md:grid-cols-2">{features.map(([t, d]) => <div key={t}><h3 className="title text-xl">{t}</h3><p className="mt-2 max-w-[56ch] text-dim">{d}</p></div>)}</div>
        </section>

        <section id="questions" className="mx-auto max-w-4xl scroll-mt-20 px-5 pb-24"><h2 className="display mb-8 text-4xl sm:text-5xl">Questions</h2><Faq items={faq} /></section>

        <section className="relative border-t border-line"><div className="sky" aria-hidden /><div className="relative mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-8 px-5 py-20"><h2 className="display max-w-[16ch] text-4xl sm:text-5xl">Somebody should be awake</h2>{start}</div></section>
      </main>

      <footer className="border-t border-line"><div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-6 px-5 py-10 text-sm text-dim"><Logo /><div className="flex flex-wrap gap-6"><a href="#checks" className="hover:text-ink">What it checks</a><a href="/docs" className="hover:text-ink">API docs</a><a href={REPO_URL} className="hover:text-ink">Source code</a><a href="/login" className="hover:text-ink">Log in</a></div></div></footer>
    </div>
  );
}
