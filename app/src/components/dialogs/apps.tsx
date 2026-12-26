import { openDialog } from "../../ui/overlay-state";
import { ConnectorsPage } from "../connectors/ConnectorsPage";

export const openApps = () => openDialog({ className: "dialog-wide dialog-apps", title: "Connect apps", body: <ConnectorsPage /> });
