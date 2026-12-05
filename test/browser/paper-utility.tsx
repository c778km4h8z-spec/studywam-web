import { MemoryRouter } from "react-router-dom";
import "../../src/index.css";
import "../../src/app-base.css";
import "../../src/theme.css";
import "../../src/msc-theme.css";
import "../../src/desktop-shell.css";
import "../../src/focus.css";
import { createRoot } from 'react-dom/client';
import AppShell from '../../src/app/AppShell.tsx';
import {AuthProvider} from '../../src/auth/AuthContext.tsx';
import SubscriptionPage from '../../src/subscription/SubscriptionPage.tsx';
import BackupPage from '../../src/backup/BackupPage.tsx';
import HistoryPage from '../../src/history/HistoryPage.tsx';
import HistorySessionList from '../../src/history/HistorySessionList.tsx';
import ReportPage from '../../src/report/ReportPage.tsx';
import MemoryPage from '../../src/memory/MemoryPage.tsx';
import PaymentAdminPage from '../../src/payment/PaymentAdminPage.tsx';
import {chartColors} from '../../src/theme.ts';
import '../../src/fonts.css';import '../../src/paper.css';import '../../src/paper-shell.css';import '../../src/app/navDrawer.css';import '../../src/subscription/subscription.css';import '../../src/payment/payment.css';
const params=new URLSearchParams(location.search), view=params.get('view')||'backup',theme=params.get('theme')==='night'?'night':'day';
const noop=()=>{},asyncNoop=async()=>{};
const history=[{id:'fixture-history-01',type:'solve',subject:'math',title:'配方法求顶点',problem:'求二次函数的顶点坐标',messages:[{role:'assistant',content:'你会先改写成什么形式？'},{role:'user',content:'先配方'}],updatedAt:'2026-09-24T00:00:00Z'}];
const entries=[{id:'fixture-entry-01',subject:'math',problem:'用配方法求二次函数顶点',status:'active',topic:'二次函数',category:'二次函数',reason:'配方',createdAt:'2026-09-23T00:00:00Z',nextReview:'2026-09-24'}];
const reportStats={activeList:entries,masteredList:[],dueCount:1,categoryData:[],chapterData:[],chapterRanking:[],reasonDetailData:[],reasonDetailRanking:[],unclassifiedTopicCount:0,unclassifiedReasonCount:0,classifiedActiveTopicCount:1,classifiedActiveReasonCount:1,weekAdded:1,struggling:[]};
const pages:Record<string,React.ReactNode>={
 subscription:<SubscriptionPage entitlement={{effectivePlanKey:'free'}}/>,
 backup:<BackupPage counts={{notebooks:4,entries:12,flashcards:30,history:6,images:2}} imageBytesLabel="2 MB" onExport={noop} onImport={noop} cloudBackup={{entitled:true,status:{counts:{notebook:4,mistake:12,flashcard:30,history:6}},onToggle:noop,onSync:noop}}/>,
 history:<HistoryPage SUBJECTS={{math:{label:'数学'}}} subject="math" historySessions={history as any} subjectSolveHistory={history as any} subjectExplainHistory={[]} HISTORY_TYPE_LABELS={{solve:'做题历史',explain:'讲题历史',chat:'聊天记录'}} handleClearHistory={noop} historyReady HistorySessionList={HistorySessionList} onContinueHistorySession={noop}/>,
 report:<ReportPage SUBJECTS={{math:{label:'数学'}}} subject="math" SCIENCE_SUBJECTS={[]} setReportScienceView={noop} scienceSubjectEntries={[]} subjectEntries={entries} reportStats={reportStats} chart={chartColors(theme)} showAllTopicTypes={false} setShowAllTopicTypes={noop} REPORT_TOP_LIMIT={5} percentFor={(a,b)=>b?a/b*100:0} showAllReasonDetails={false} setShowAllReasonDetails={noop} topicLabelFor={()=>'二次函数'} reasonLabelFor={()=>'配方'} resetAll={noop} ReportRankingList={()=>null} accessToken="" entries={entries} historySessions={history} onOpenReview={noop}/>,
 memory:<MemoryPage state={{status:'ready',writable:true,limit:50,memories:[{id:'fixture-memory-01',source:'user',kind:'other',subject:null,content:'讲题时每次只提示一步，让我先试着自己想出来。',evidence:[],createdAt:'2026-09-24',updatedAt:'2026-09-24',lastUsedAt:null}]}} add={asyncNoop} update={asyncNoop} remove={asyncNoop} clearAll={asyncNoop} reload={asyncNoop}/>,
 payment:<PaymentAdminPage onBack={noop} theme={theme}/>,
};
createRoot(document.getElementById('root')!).render(<MemoryRouter><AuthProvider>{params.has('standalone') ? pages[view] : <AppShell tab="mine" theme={theme} entitlement hasFeature={()=>true} onTabChange={noop} onDismissStopConfirm={noop} pageClassName="msc-page">{pages[view]}</AppShell>}</AuthProvider></MemoryRouter>);
