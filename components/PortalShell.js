import Head from 'next/head';
import AppShell from './AppShell';
import { siteNameOrDefault } from '../lib/siteName';

// The page frame the feature pages use, in this repo's own shell. Takes the
// props lib/portal.js pageViewer() returns.
export default function PortalShell({ user, isAdmin, siteName, title, children }) {
  return (
    <AppShell user={user} isAdmin={isAdmin} approved siteName={siteName}>
      <Head>
        <title>{`${title} · ${siteNameOrDefault(siteName)}`}</title>
      </Head>
      <h1 className="pt-page-title">{title}</h1>
      {children}
    </AppShell>
  );
}
