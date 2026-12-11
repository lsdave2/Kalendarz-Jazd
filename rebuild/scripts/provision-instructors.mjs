import {createClient} from '@supabase/supabase-js';
import {assertNewProject,config,connect,projectRef,safeError} from './config.mjs';

const profiles=[
  {login:'kasia',name:'Kasia',passwordKey:'INSTRUCTOR_KASIA_PASSWORD'},
  {login:'hania',name:'Hania',passwordKey:'INSTRUCTOR_HANIA_PASSWORD'},
];
let db;
try {
  const cfg=await config();
  assertNewProject(cfg.DATABASE_URL);
  if(!cfg.SUPABASE_AUTH_ADMIN_KEY)throw new Error('Set SUPABASE_AUTH_ADMIN_KEY in the private v2 environment to provision Auth accounts.');
  db=await connect(cfg.DATABASE_URL);
  const auth=createClient(`https://${projectRef}.supabase.co`,cfg.SUPABASE_AUTH_ADMIN_KEY,{
    auth:{persistSession:false,autoRefreshToken:false},
  }).auth.admin;
  const {rows:[prerequisites]}=await db.query(`
    select to_regclass('horsebook.instructor_members') is not null as migrated,
      (select quote_ident(n.nspname) from pg_extension e join pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto') as crypto_schema`);
  if(!prerequisites.migrated)throw new Error('Apply v2 migration 022 before provisioning the instructor accounts.');
  if(!prerequisites.crypto_schema)throw new Error('The v2 database requires the pgcrypto extension to generate the Auth password hashes.');

  for(const {login,name,passwordKey} of profiles){
    const email=`${login}@instructors.horsebook.invalid`;
    const {rows:[state]}=await db.query(`
      select (select id from auth.users where lower(email)=$1) as auth_id,
        (select user_id from horsebook.instructor_members where login_name=$2) as member_id,
        exists(select 1 from horsebook.admin_login_aliases where login_name=$2) as admin_alias`,[email,login]);
    if(state.admin_alias||(state.member_id&&state.member_id!==state.auth_id))throw new Error(`The alias ${login} already belongs to a different account.`);
    let user;
    if(state.auth_id){
      const {data,error}=await auth.getUserById(state.auth_id);
      if(error)throw error;
      user=data.user;
      if(user?.app_metadata?.horsebook_instructor_login!==login)throw new Error(`An unrelated Auth account already uses the email for ${login}.`);
    }else{
      const password=cfg[passwordKey];
      if(!password)throw new Error(`Set ${passwordKey} in the private v2 environment to create this account.`);
      // Import a bcrypt hash for these two starter accounts using the Auth Admin API.
      // This keeps the project-wide password policy in place.
      const pgcrypto=prerequisites.crypto_schema;
      const {rows:[{hash}]}=await db.query(`select ${pgcrypto}.crypt($1,${pgcrypto}.gen_salt('bf',12)) as hash`,[password]);
      const {data,error}=await auth.createUser({email,email_confirm:true,password_hash:hash,app_metadata:{horsebook_instructor_login:login}});
      if(error)throw error;
      user=data.user;
    }
    if(!user?.id)throw new Error(`Supabase Auth did not return an ID for ${login}.`);
    const membership=await db.query(`
      insert into horsebook.instructor_members(user_id,login_name,display_name)
      select $1,$2,$3 where not exists(select 1 from horsebook.admin_members where user_id=$1)
      on conflict (login_name) do update set display_name=excluded.display_name
      where instructor_members.user_id=excluded.user_id returning user_id`,[user.id,login,name]);
    if(membership.rowCount!==1)throw new Error(`Could not link the instructor account for ${login}.`);
    console.log(`Instructor account configured for ${name}.`);
  }
} catch(error) {
  console.error(safeError(error));process.exitCode=1;
} finally {
  await db?.end();
}
