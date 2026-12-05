/**
 * 注销账号的确认口令（协议值）：客户端把它原样发给 account-status，服务端逐字比对。
 * 界面上让用户输入的是当前语言的确认语（见 src/copy/restricted.ts），输入正确后客户端发送这个固定值，
 * 所以切换界面语言不需要改服务端，也不影响已在运行的旧版本。
 */
export const ACCOUNT_DELETE_CONFIRMATION = "永久删除我的账号";
