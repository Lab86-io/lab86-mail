/** Development-only transport adapters for the real AppShell. */
export default {
  name: 'synthetic-providers',
  setup(builder) {
    builder.onResolve({ filter: /^(next\/navigation|convex\/react|@clerk\/nextjs)$/ }, (args) => ({
      path: args.path,
      namespace: 'fixture',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
      loader: 'js',
      contents:
        path === 'next/navigation'
          ? `export const useRouter=()=>({push:(url)=>{history.pushState(null,'',url);dispatchEvent(new PopStateEvent('popstate'))},replace:(url)=>history.replaceState(null,'',url),refresh:()=>{}}); export const usePathname=()=>'/'; export const useSearchParams=()=>new URLSearchParams(location.search); export const useParams=()=>({}); export const redirect=(url)=>{throw Error('Synthetic redirect: '+url)}; export const notFound=()=>{throw Error('Synthetic 404')}; export const RedirectType={push:'push',replace:'replace'};`
          : path === '@clerk/nextjs'
            ? `export const UserButton=()=>null; export const useUser=()=>({user:null,isLoaded:true,isSignedIn:false}); export const useAuth=()=>({isLoaded:true,isSignedIn:false,getToken:async()=>null}); export const useClerk=()=>({}); export const useReverification=(fetcher)=>fetcher; export const ClerkProvider=({children})=>children; export const SignedIn=()=>null; export const SignedOut=({children})=>children; export const SignInButton=({children})=>children;`
            : `import { useSyncExternalStore } from 'react'; import { getFunctionName } from 'convex/server'; const resultCache = new Map(); export class ConvexReactClient{setAuth(){} clearAuth(){} close(){}}; export const ConvexProvider=({children})=>children; export const ConvexProviderWithAuth=ConvexProvider; export const useConvexAuth=()=>({isAuthenticated:true,isLoading:false}); const live=()=>globalThis.__appPreviewLive; const useLive=(name)=>useSyncExternalStore((listener)=>live()?.subscribe(listener)??(()=>{}),()=>{if(!name)return undefined; const value=live()?.read(name); return value===undefined?globalThis.__appPreviewQueryResults?.[name]:value}); export const useQuery=(query,args)=>useLive(args==='skip'?'':getFunctionName(query)); export const useQuery_experimental=({query,args})=>{const name=getFunctionName(query); const data=useLive(name); if(args==='skip'||data===undefined)return {status:'pending'}; if(resultCache.get(name)?.data!==data)resultCache.set(name,{status:'success',data});return resultCache.get(name)}; export const useQueries=()=>({}); export const useMutation=()=>async()=>{throw Error('No real mutations in preview')}; export const useAction=useMutation; export const usePaginatedQuery=()=>({results:[],status:'Exhausted',loadMore:()=>{}}); export const useConvex=()=>({query:async()=>[],mutation:async()=>{throw Error('No mutations')}});`,
    }));
  },
};
