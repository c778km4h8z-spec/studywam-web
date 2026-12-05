import { Link } from "react-router-dom";
import AppShell from "../app/AppShell.tsx";
import { useTabNavigator } from "../app/routeGuards.tsx";
import { useTimeTheme } from "../theme.ts";
import LanguageSwitch from "../i18n/LanguageSwitch.tsx";
import { helpCopy } from "../copy/help.ts";
import HelpPage from "./HelpPage.tsx";

/** Public reading uses the same paper shell, without mounting account runtime. */
export default function PublicHelp() {
  const navigate = useTabNavigator();
  const theme = useTimeTheme();
  return <AppShell tab="help" theme={theme} onTabChange={navigate} hasFeature={() => true}
    onNewProblem={() => navigate("solve")} onSearchHistory={() => navigate("history")}
    pageClassName="msc-page" onDismissStopConfirm={() => {}}
    headerControls={<><LanguageSwitch /><Link className="msc-btn msc-btn-ghost" to="/">{helpCopy.login}</Link></>}>
    <HelpPage signedIn={false} />
  </AppShell>;
}
