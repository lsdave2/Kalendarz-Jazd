import {useEffect,useState,type ComponentProps,type FormEvent,type ReactNode} from 'react';
import type {Session} from '@supabase/supabase-js';
import {authEmailEnabled,authLink,supabase} from './api';
import {Field,Icon} from './components';
import {t,useLanguage} from './i18n';

const setupKey='horsebook-v2-password-setup';
function passwordSetupUser(userId?:string){
  try{
    if(userId===undefined)return sessionStorage.getItem(setupKey);
    if(userId)sessionStorage.setItem(setupKey,userId);
    else sessionStorage.removeItem(setupKey);
  }catch{/* The current tab can still finish setup. */}
  return null;
}

export function LanguageSelect(){
  const [language,setLanguage]=useLanguage();
  return <Field label={t('Język')}>
    <select id="setting-lang-select" className="form-input" value={language} onChange={e=>setLanguage(e.target.value as 'pl'|'en')}>
      <option value="pl" lang="pl">Polski</option><option value="en" lang="en">English</option>
    </select>
  </Field>;
}

export function StaffPage({children}:{children:ReactNode}){
  return <>
    <header className="app-header"><h1><Icon name="calendar_month"/><span>Stajnia Rotmistrz</span></h1></header>
    <main className="page v2-staff-page">
      <section className="settings-section">{children}</section>
      <section className="settings-section"><LanguageSelect/></section>
    </main>
  </>;
}

export function StaffSession({children}:{children:(session:Session)=>ReactNode}){
  useLanguage();
  const [session,setSession]=useState<Session|null|undefined>();
  const [setupUser,setSetupUser]=useState(passwordSetupUser);
  const [linkFailed,setLinkFailed]=useState(false);

  function requirePassword(userId:string){
    passwordSetupUser(userId);
    setSetupUser(userId||null);
  }

  useEffect(()=>{
    const auth=supabase!.auth;
    let active=true,initialized=false;
    const {data:{subscription}}=auth.onAuthStateChange((event,next)=>{
      if(!initialized)return;
      if(event==='PASSWORD_RECOVERY'&&next)requirePassword(next.user.id);
      if(event==='SIGNED_OUT')requirePassword('');
      if(event==='SIGNED_IN')setLinkFailed(false);
      setSession(next);
    });
    void (async()=>{
      const {error}=await auth.initialize();
      const {data}=await auth.getSession();
      if(!active)return;
      if(authLink){
        if(authLink==='setup'&&!error&&data.session)requirePassword(data.session.user.id);
        else setLinkFailed(true);
        const url=new URL(location.href);
        for(const param of ['error','error_code','error_description'])url.searchParams.delete(param);
        url.hash='';
        history.replaceState(history.state,'',url);
      }
      initialized=true;
      setSession(data.session);
    })();
    return ()=>{active=false;subscription.unsubscribe();};
  },[]);

  if(session===undefined)return <StaffPage><p role="status">{t('Wczytywanie danych…')}</p></StaffPage>;
  if(session&&linkFailed)return <StaffPage>
    <p role="alert">{t('Link wygasł lub jest nieprawidłowy.')}</p>
    <button className="btn btn-primary v2-wide" onClick={()=>setLinkFailed(false)}>{t('Wróć do aplikacji')}</button>
  </StaffPage>;
  if(!session)return <StaffPage><CredentialsForm invalidLink={linkFailed}/></StaffPage>;
  if(setupUser===session.user.id)return <StaffPage><PasswordForm email={session.user.email} onComplete={()=>requirePassword('')}/></StaffPage>;
  return children(session);
}

type AuthMessage=Parameters<typeof t>[0];

function PasswordInput(props:Pick<ComponentProps<'input'>,'id'|'autoComplete'|'minLength'|'value'|'onChange'>){
  const [visible,setVisible]=useState(false);
  const label=t(visible?'Ukryj hasło':'Pokaż hasło');
  return <div className="v2-password-input">
    <input {...props} className="form-input" type={visible?'text':'password'} autoCapitalize="none" spellCheck={false} required/>
    <button type="button" aria-label={label} aria-controls={props.id} title={label} onClick={()=>setVisible(value=>!value)}>
      <Icon name={visible?'visibility_off':'visibility'}/>
    </button>
  </div>;
}

function CredentialsForm({invalidLink}:{invalidLink:boolean}){
  const [reset,setReset]=useState(invalidLink&&authEmailEnabled);
  const [email,setEmail]=useState(''),[password,setPassword]=useState('');
  const [error,setError]=useState<AuthMessage|null>(invalidLink?'Link wygasł lub jest nieprawidłowy.':null);
  const [sent,setSent]=useState(false),[busy,setBusy]=useState(false);
  function switchMode(next:boolean){
    setReset(next);setPassword('');setError(null);setSent(false);
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    setBusy(true);setError(null);
    try{
      if(reset){
        const {error}=await supabase!.auth.resetPasswordForEmail(email.trim(),{redirectTo:location.origin+location.pathname});
        if(error&&error.code!=='user_not_found')throw error;
        setSent(true);
      }else{
        const {error}=await supabase!.auth.signInWithPassword({email:email.trim(),password});
        if(error)throw error;
      }
    }catch(error){
      const code=typeof error==='object'&&error&&'code' in error?error.code:null;
      if(code==='over_request_rate_limit'||code==='over_email_send_rate_limit')setError('Zbyt wiele prób. Spróbuj ponownie za chwilę.');
      else if(code==='invalid_credentials'||code==='email_not_confirmed')setError('Nieprawidłowy adres e-mail lub hasło.');
      else setError(reset?'Nie udało się wysłać linku. Spróbuj ponownie.':'Nie udało się zalogować. Spróbuj ponownie.');
    }finally{setBusy(false);}
  }
  return <>
    <h2>{t(reset?'Odzyskaj hasło':'Logowanie dla personelu')}</h2>
    <form className="v2-stack" onSubmit={submit}>
      <fieldset disabled={busy}>
        {!sent&&<>
          <Field label={t('Adres e-mail')}><input className="form-input" type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)}/></Field>
          {!reset&&<Field label={t('Hasło')}><PasswordInput autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></Field>}
          {error&&<p className="v2-error" role="alert">{t(error)}</p>}
          <button className="btn btn-primary v2-wide" type="submit">{t(reset?'Wyślij link do zmiany hasła':busy?'Logowanie…':'Zaloguj')}</button>
        </>}
        {sent&&<p role="status">{t('Jeśli istnieje konto z tym adresem, otrzymasz e-mail z linkiem do zmiany hasła.')}</p>}
        {authEmailEnabled&&<button className="btn btn-secondary v2-wide" type="button" onClick={()=>switchMode(!reset)}>{t(reset?'Wróć do logowania':'Nie pamiętasz hasła?')}</button>}
      </fieldset>
    </form>
  </>;
}

function PasswordForm({email,onComplete}:{email?:string;onComplete:()=>void}){
  const [password,setPassword]=useState(''),[confirmation,setConfirmation]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState<AuthMessage|null>(null);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    setError(null);
    if(password!==confirmation){setError('Hasła muszą być takie same.');return;}
    setBusy(true);
    try{
      const {error}=await supabase!.auth.updateUser({password});
      if(error){setError(error.code==='weak_password'?'Wybierz dłuższe lub silniejsze hasło.':error.code==='same_password'?'Wybierz hasło inne niż dotychczasowe.':'Nie udało się zapisać hasła. Spróbuj ponownie.');return;}
      onComplete();
    }catch{setError('Nie udało się zapisać hasła. Spróbuj ponownie.');}
    finally{setBusy(false);}
  }
  return <>
    <h2>{t('Ustaw nowe hasło')}</h2>
    <form className="v2-stack" onSubmit={submit}>
      <fieldset disabled={busy}>
        {email&&<Field label={t('Adres e-mail')}><input className="form-input" type="email" autoComplete="username" readOnly value={email}/></Field>}
        <Field label={t('Nowe hasło')}><PasswordInput autoComplete="new-password" minLength={8} value={password} onChange={e=>setPassword(e.target.value)}/></Field>
        <Field label={t('Powtórz nowe hasło')}><PasswordInput autoComplete="new-password" minLength={8} value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></Field>
        {error&&<p className="v2-error" role="alert">{t(error)}</p>}
        <button className="btn btn-primary v2-wide" type="submit">{t('Zapisz hasło')}</button>
        <button className="btn btn-secondary v2-wide" type="button" onClick={async()=>{
          setBusy(true);setError(null);
          try{const {error}=await supabase!.auth.signOut({scope:'local'});if(error)throw error;}
          catch{setError('Nie udało się wylogować. Spróbuj ponownie.');}
          finally{setBusy(false);}
        }}>{t('Wyloguj')}</button>
      </fieldset>
    </form>
  </>;
}
