import {createClient} from '@supabase/supabase-js';
import {assertNewProject,config,connect,projectRef,safeError} from './config.mjs';

const aliases=['kasia','hania'];
const emails=aliases.map(alias=>`${alias}@instructors.horsebook.invalid`);
const checkOnly=process.argv.includes('--check');
let db;
try{
  const cfg=await config();
  assertNewProject(cfg.DATABASE_URL);
  db=await connect(cfg.DATABASE_URL);
  const {rows}=await db.query(`
    select id,lower(email) as email,raw_app_meta_data->>'horsebook_instructor_login' as provisioned_login,
      exists(select 1 from horsebook.admin_members where user_id=u.id) as is_admin
    from auth.users u where lower(email)=any($1::text[])`,[emails]);

  for(const user of rows){
    if(user.is_admin||user.provisioned_login!==aliases[emails.indexOf(user.email)]){
      throw new Error('A matching email belongs to an admin or an unrecognized account. No accounts were deleted.');
    }
  }
  if(checkOnly||rows.length===0){
    console.log(`Verified ${rows.length} matching placeholder instructor account(s).`);
  }else{
    if(!cfg.SUPABASE_AUTH_ADMIN_KEY)throw new Error('Set SUPABASE_AUTH_ADMIN_KEY in the private v2 environment to retire the placeholder accounts.');
    const auth=createClient(`https://${projectRef}.supabase.co`,cfg.SUPABASE_AUTH_ADMIN_KEY,{
      auth:{persistSession:false,autoRefreshToken:false},
    }).auth.admin;
    for(const user of rows){
      const {error}=await auth.deleteUser(user.id);
      if(error&&error.code!=='user_not_found')throw error;
    }
    const remaining=await db.query('select 1 from auth.users where lower(email)=any($1::text[])',[emails]);
    if(remaining.rowCount)throw new Error('Placeholder account removal could not be verified.');
    console.log(`Retired ${rows.length} placeholder instructor account(s).`);
  }
}catch(error){
  console.error(safeError(error));process.exitCode=1;
}finally{
  await db?.end();
}
