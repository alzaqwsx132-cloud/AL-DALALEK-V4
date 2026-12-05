import { createClient } from 'npm:@supabase/supabase-js@2.57.4';

const url = Deno.env.get('SUPABASE_URL')!;
const serverKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const publicKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: corsHeaders });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (request.method !== 'POST') return reply({ error: 'method' }, 405);
  try {
    const { username, password } = await request.json();
    if (typeof username !== 'string' || typeof password !== 'string'
      || username.length > 254 || password.length > 1024) return reply({ outcome: 'invalid' });
    const options = { auth: { persistSession: false, autoRefreshToken: false } };
    const admin = createClient(url, serverKey, options);
    const client = createClient(url, publicKey, options);
    const attempt = await admin.rpc('take_inventory_login_attempt', { p_username: username });
    if (attempt.error || !attempt.data) return reply({ outcome: 'error' });
    const { data, error } = await admin.rpc('verify_inventory_login', { p_username: username, p_password: password });
    if (error) return reply({ outcome: 'error' });
    const account = data?.[0];
    if (!account) return reply({ outcome: 'invalid' });

    let authId = account.linked_auth_id;
    let email: string | undefined;
    if (authId) {
      const existing = await admin.auth.admin.getUserById(authId);
      email = existing.data?.user?.email;
      if (!email) return reply({ outcome: 'error' });
    } else {
      // Only server-created, unpredictable addresses can be attached to an existing app account.
      email = `inventory-${crypto.randomUUID()}@dalalek.app`;
      const created = await admin.auth.admin.createUser({ email, email_confirm: true });
      authId = created.data?.user?.id;
      if (created.error || !authId) return reply({ outcome: 'error' });
      const linked = await admin.rpc('link_inventory_login', {
        p_user_id: account.id, p_auth_id: authId, p_auth_version: account.auth_version,
      });
      if (linked.error || linked.data !== true) {
        await admin.auth.admin.deleteUser(authId);
        return reply({ outcome: 'error' });
      }
    }

    const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    if (link.error || !link.data.properties?.hashed_token) return reply({ outcome: 'error' });
    const signed = await client.auth.verifyOtp({ type: 'magiclink', token_hash: link.data.properties.hashed_token });
    const session = signed.data.session;
    if (!session || session.user.id !== authId) return reply({ outcome: 'error' });
    return reply({
      outcome: 'ok',
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
  } catch {
    return reply({ outcome: 'error' });
  }
});
