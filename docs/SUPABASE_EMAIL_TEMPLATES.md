# Supabase 邮件模板（中英两版）

Supabase 每种邮件只有一个模板，所以在同一个模板里按账号资料选语言：

- 前端注册时把当前界面语言写进账号资料 `user_metadata.locale`（`zh` 或 `en`）；已登录用户切换语言后也会同步更新（`src/i18n/accountLocale.ts`）。
- 模板里用 `{{ .Data.locale }}` 读这个值：`en` 显示英文，其它（包括没有这个字段的老账号）显示中文。
- 老账号登录一次、并在英文界面下打开过应用后，找回密码邮件才会变成英文；在此之前仍是中文。

设置位置：Supabase 控制台 → Authentication → Email Templates。改完点 Save，不需要重新部署网站。

## 1. Confirm signup（注册验证码）

**Subject**（标题只能写一种时用中英并列，避免模板语法在标题里不生效）：

```
StudyWAM 注册验证码 / Your StudyWAM sign-up code
```

**Message body**：

```html
{{ if eq .Data.locale "en" }}
<h2>Your StudyWAM sign-up code</h2>
<p>Enter this 6-digit code to finish signing up:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:8px">{{ .Token }}</p>
<p>If you didn't try to sign up, you can ignore this email.</p>
{{ else }}
<h2>StudyWAM 注册验证码</h2>
<p>请输入以下 6 位验证码完成注册：</p>
<p style="font-size:32px;font-weight:700;letter-spacing:8px">{{ .Token }}</p>
<p>如果不是你本人操作，请忽略这封邮件。</p>
{{ end }}
```

必须保留 `{{ .Token }}`：注册页只接受 6 位验证码，不走链接。

## 2. Reset Password（找回密码）

**Subject**：

```
重设 StudyWAM 密码 / Reset your StudyWAM password
```

**Message body**：

```html
{{ if eq .Data.locale "en" }}
<h2>Reset your StudyWAM password</h2>
<p>Tap the button below to set a new password. The link works once and expires soon.</p>
<p><a href="{{ .ConfirmationURL }}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#2b2724;color:#faf6ee;text-decoration:none">Set a new password</a></p>
<p>If you didn't ask to reset your password, you can ignore this email; your password stays the same.</p>
{{ else }}
<h2>重设 StudyWAM 密码</h2>
<p>点击下面的按钮设置新密码。链接只能使用一次，并会在一段时间后失效。</p>
<p><a href="{{ .ConfirmationURL }}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#2b2724;color:#faf6ee;text-decoration:none">设置新密码</a></p>
<p>如果不是你本人申请重设密码，请忽略这封邮件，原密码不会改变。</p>
{{ end }}
```

必须保留 `{{ .ConfirmationURL }}`：找回密码走链接，打开后回到网站的重设密码页。

## 3. 改完后的检查

1. 在英文界面用一个新邮箱注册 → 收到英文验证码邮件，验证码能完成注册。
2. 在中文界面用另一个新邮箱注册 → 收到中文邮件。
3. 用第 1 步的账号在登录页点「Forgot password」→ 收到英文邮件，链接能打开重设密码页并改成功。
4. 如果邮件里原样出现 `{{ if` 之类的文字，说明模板语法没被识别：把正文换回只含中文的旧版本，并告诉我。
