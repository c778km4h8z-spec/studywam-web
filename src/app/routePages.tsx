import { lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from "react";
import { AccountSubpageBackBar } from "./AppShell.tsx";

type RouteProps = Record<string, unknown>;

type BackRouteProps = RouteProps & {
  onBack: () => void;
};

type ReportStats = Record<string, unknown>;

type LazyRoutePage = LazyExoticComponent<ComponentType<RouteProps>>;

type ReportsRouteProps = BackRouteProps & {
  subject: string;
  SCIENCE_SUBJECTS: string[];
  scienceSubjectEntries: unknown[];
  subjectEntries: unknown[];
  subjectStats: ReportStats;
  scienceStats: ReportStats;
};

const MyPage = lazy(() => import("../account/MyPage.tsx")) as unknown as LazyRoutePage;
const BackupPage = lazy(() => import("../backup/BackupPage.tsx")) as unknown as LazyRoutePage;
const SubscriptionPage = lazy(() => import("../subscription/SubscriptionPage.tsx")) as unknown as LazyRoutePage;
const HistoryPage = lazy(() => import("../history/HistoryPage.tsx")) as unknown as LazyRoutePage;
const ReportPage = lazy(() => import("../report/ReportPage.tsx")) as unknown as LazyRoutePage;
const MemoryRouteView = lazy(() => import("../memory/MemoryRouteView.tsx")) as unknown as LazyRoutePage;

export function AccountRoute(props: RouteProps) {
  return <MyPage {...props} />;
}

export function BackupRoute({ onBack, ...props }: BackRouteProps) {
  return (
    <>
      <AccountSubpageBackBar onBack={onBack} />
      <BackupPage {...props} />
    </>
  );
}

export function SubscriptionRoute({ onBack, ...props }: BackRouteProps) {
  return (
    <>
      <AccountSubpageBackBar onBack={onBack} />
      <SubscriptionPage {...props} />
    </>
  );
}

export function MemoryRoute({ onBack, ...props }: BackRouteProps) {
  return (
    <>
      <AccountSubpageBackBar onBack={onBack} />
      <MemoryRouteView {...props} />
    </>
  );
}

export function HistoryRoute({ onBack, ...props }: BackRouteProps) {
  return (
    <>
      <AccountSubpageBackBar onBack={onBack} />
      <HistoryPage {...props} />
    </>
  );
}

export function ReportsRoute({ onBack, ...props }: ReportsRouteProps) {
  const {
    subject,
    SCIENCE_SUBJECTS,
    scienceSubjectEntries,
    subjectEntries,
    subjectStats,
    scienceStats,
  } = props;
  const [reportScienceView, setReportScienceView] = useState(false);
  const [showAllTopicTypes, setShowAllTopicTypes] = useState(false);
  const [showAllReasonDetails, setShowAllReasonDetails] = useState(false);

  useEffect(() => {
    setShowAllTopicTypes(false);
    setShowAllReasonDetails(false);
  }, [subject]);

  useEffect(() => {
    setShowAllTopicTypes(false);
    setShowAllReasonDetails(false);
  }, [reportScienceView]);

  const showScienceCombined = reportScienceView && SCIENCE_SUBJECTS.includes(subject);
  const reportStats = showScienceCombined ? scienceStats : subjectStats;
  const reportEntries = showScienceCombined ? scienceSubjectEntries : subjectEntries;

  return (
    <>
      <AccountSubpageBackBar onBack={onBack} />
      <ReportPage
        {...props}
        showScienceCombined={showScienceCombined}
        reportScienceView={reportScienceView}
        setReportScienceView={setReportScienceView}
        reportStats={reportStats}
        showAllTopicTypes={showAllTopicTypes}
        setShowAllTopicTypes={setShowAllTopicTypes}
        showAllReasonDetails={showAllReasonDetails}
        setShowAllReasonDetails={setShowAllReasonDetails}
        entries={reportEntries}
      />
    </>
  );
}
