"""The words the sign-up engine reads pages by: what a sign-up, next, skip or log-in button says, what a screen asking
for a phone number or a card says, which fields are which. In the languages sites are most often shown in; a
profile's proxy decides the country, and so often the site's language. The AI rescue covers what isn't here, and a
site's saved route remembers the words it learned there.

Matching is on lower-case text with accents kept (they tell words apart in several languages). Short Latin words
match whole words only ("join" is not in "joined"); phrases and other scripts match anywhere in the text."""
from __future__ import annotations

import re
import unicodedata
from typing import Iterable

# ---------------------------------------------------------------------------
# Buttons
# ---------------------------------------------------------------------------

# Opens the sign-up form from a home page or a log-in page.
CREATE = [
    # English
    "sign up", "signup", "sign-up", "register", "create account", "create an account", "create your account", "create free account",
    "create a free account", "make an account", "open an account", "open account", "join", "join us", "join now", "join free",
    "join for free", "become a member", "enroll", "enrol", "get started", "get started free", "get started for free", "start free",
    "start for free", "try for free", "try it free", "start now", "sign up free", "sign up for free", "sign up with email",
    "continue with email", "use email instead", "sign up with your email", "register now", "create one", "new account",
    "create my account", "register for free", "sign up now", "create account with email",
    # German
    "registrieren", "jetzt registrieren", "konto erstellen", "konto anlegen", "kostenlos registrieren", "anmelden und loslegen",
    # French
    "s'inscrire", "s’inscrire", "inscription", "créer un compte", "créer mon compte", "inscrivez-vous", "rejoindre",
    # Spanish
    "registrarse", "regístrate", "registrate", "crear cuenta", "crear una cuenta", "únete", "unete", "crea tu cuenta",
    # Portuguese
    "cadastrar", "cadastre-se", "criar conta", "criar uma conta", "inscrever-se", "registar", "registe-se",
    # Italian
    "registrati", "crea account", "crea un account", "iscriviti",
    # Dutch
    "registreren", "account aanmaken", "aanmelden", "maak een account",
    # Swedish, Danish, Norwegian, Finnish
    "skapa konto", "registrera", "opret konto", "tilmeld", "opprett konto", "registrer deg", "luo tili", "rekisteröidy",
    # Polish, Czech, Romanian, Hungarian
    "zarejestruj się", "załóż konto", "utwórz konto", "registrovat", "vytvořit účet", "înregistrare", "creează cont",
    "regisztráció", "fiók létrehozása",
    # Russian, Ukrainian
    "регистрация", "зарегистрироваться", "создать аккаунт", "создать учетную запись", "реєстрація", "зареєструватися",
    "створити акаунт",
    # Greek, Turkish
    "εγγραφή", "δημιουργία λογαριασμού", "kaydol", "kayıt ol", "hesap oluştur", "üye ol",
    # Arabic, Hebrew, Persian
    "إنشاء حساب", "التسجيل", "سجل", "اشترك", "הרשמה", "צור חשבון", "ثبت نام", "ایجاد حساب",
    # Hindi, Bengali
    "साइन अप", "खाता बनाएं", "रजिस्टर करें", "पंजीकरण", "সাইন আপ", "অ্যাকাউন্ট তৈরি",
    # Indonesian, Malay, Vietnamese, Thai, Filipino
    "daftar", "buat akun", "daftar sekarang", "đăng ký", "tạo tài khoản", "สมัครสมาชิก", "ลงทะเบียน", "mag-sign up",
    # Japanese, Chinese, Korean
    "新規登録", "会員登録", "アカウント作成", "アカウントを作成", "注册", "註冊", "创建账户", "建立帳戶", "免费注册",
    "회원가입", "가입하기", "계정 만들기",
]
# Only when nothing better is on the page: these often mean something else (a newsletter, a waiting list).
CREATE_WEAK = ["subscribe", "join waitlist", "join the waitlist", "get access", "request invite", "request access", "start", "try now",
               "try it now", "get the app"]
# Link text on a log-in page that leads to sign-up.
NEW_HERE = ["don't have an account", "don’t have an account", "do not have an account", "no account", "new here", "new user",
            "new to", "not a member", "create one", "need an account", "first time here",
            "noch kein konto", "pas encore de compte", "no tienes cuenta", "¿no tienes una cuenta", "não tem uma conta",
            "non hai un account", "nog geen account", "нет аккаунта", "нет учетной записи", "hesabın yok mu", "belum punya akun",
            "chưa có tài khoản", "アカウントをお持ちでない", "没有账户", "没有帐号", "계정이 없으신가요"]
# Moves a form on to its next screen.
NEXT = [
    "continue", "next", "proceed", "create", "create account", "sign up", "register", "join", "verify", "confirm", "submit",
    "done", "finish", "let's go", "let’s go", "agree and continue", "i agree", "accept and continue", "get started", "save",
    "save and continue", "continue with email", "send code", "send verification code", "send link", "send me a link",
    "email me a link", "verify email", "next step", "complete", "complete sign up", "complete registration", "ok", "go",
    "weiter", "fortfahren", "bestätigen", "absenden", "fertig", "speichern", "continuer", "suivant", "valider", "confirmer",
    "terminer", "envoyer", "continuar", "siguiente", "confirmar", "enviar", "listo", "próximo", "avançar", "concluir",
    "continua", "avanti", "conferma", "invia", "fatto", "doorgaan", "volgende", "bevestigen", "verzenden", "dalej",
    "kontynuuj", "potwierdź", "далее", "продолжить", "подтвердить", "отправить", "готово", "devam", "ileri", "onayla",
    "gönder", "lanjut", "lanjutkan", "berikutnya", "konfirmasi", "kirim", "tiếp tục", "tiếp theo", "xác nhận", "gửi",
    "次へ", "続ける", "確認", "送信", "下一步", "继续", "確認", "提交", "다음", "계속", "확인", "التالي", "متابعة", "تأكيد",
    "आगे", "जारी रखें", "पुष्टि करें", "ถัดไป", "ดำเนินการต่อ",
]
# Closes a tour, a welcome window or a nag, in the order to prefer.
SKIP = [
    ["skip", "skip tour", "skip all", "skip for now", "skip this", "skip intro", "überspringen", "passer", "ignorer", "omitir",
     "saltar", "pular", "salta", "overslaan", "pomiń", "пропустить", "atla", "lewati", "bỏ qua", "スキップ", "跳过", "건너뛰기",
     "تخطي", "छोड़ें"],
    ["not now", "maybe later", "later", "no thanks", "no, thanks", "remind me later", "i'll do it later", "i’ll do it later",
     "do this later", "not right now", "nicht jetzt", "später", "plus tard", "pas maintenant", "non merci", "ahora no",
     "más tarde", "no, gracias", "agora não", "mais tarde", "non ora", "più tardi", "niet nu", "nie teraz", "не сейчас",
     "позже", "şimdi değil", "nanti", "để sau", "後で", "稍后", "나중에", "ليس الآن", "बाद में"],
    ["close", "dismiss", "×", "✕", "✖", "x", "schließen", "fermer", "cerrar", "fechar", "chiudi", "sluiten", "zamknij",
     "закрыть", "kapat", "tutup", "đóng", "閉じる", "关闭", "닫기", "إغلاق", "बंद करें"],
    ["got it", "ok", "okay", "done", "finish", "finish tour", "end tour", "understood", "verstanden", "compris", "entendido",
     "entendi", "capito", "begrepen", "rozumiem", "понятно", "anladım", "mengerti", "đã hiểu", "了解", "知道了", "확인"],
]
# Never pressed by the engine, wherever they are.
NEVER = [
    "upgrade", "buy", "purchase", "pay", "pay now", "checkout", "check out", "subscribe now", "start trial", "start free trial",
    "start my trial", "free trial", "add payment", "add card", "add a card", "enter card", "invite", "send invite", "invite team",
    "invite your team", "invite members", "allow", "enable notifications", "turn on notifications", "allow notifications",
    "connect", "connect account", "import contacts", "find friends", "sync contacts", "delete", "remove", "deactivate",
    "close account", "sign out", "log out", "logout", "unsubscribe", "rate us", "rate the app", "donate", "share",
    "post", "publish", "send", "book now", "order", "place order", "add to cart", "install", "download the app",
    "upgraden", "kaufen", "jetzt kaufen", "abonnieren", "acheter", "s'abonner", "comprar", "suscribirse", "assinar",
    "acquista", "abbonati", "kopen", "kup", "купить", "подписаться", "satın al", "beli", "mua", "購入", "购买", "구매",
    "شراء", "खरीदें",
]
# Sign-in buttons: wanted on a log-in run, avoided on a sign-up run (they lead away from the form).
LOGIN = ["log in", "login", "sign in", "signin", "log into", "sign into", "continue to log in", "anmelden", "einloggen",
         "se connecter", "connexion", "iniciar sesión", "entrar", "acceder", "accedi", "inloggen", "zaloguj", "войти",
         "giriş yap", "masuk", "đăng nhập", "ログイン", "登录", "登入", "로그인", "تسجيل الدخول", "लॉग इन", "साइन इन"]
GOOGLE = ["continue with google", "sign up with google", "sign in with google", "log in with google", "register with google",
          "google", "mit google fortfahren", "continuer avec google", "continuar con google", "continuar com o google",
          "continua con google", "doorgaan met google", "продолжить с google", "google ile devam et", "lanjutkan dengan google"]
OTHER_SOCIAL = ["apple", "facebook", "microsoft", "github", "twitter", "linkedin", "discord", "yahoo", "amazon", "line", "kakao",
                "wechat", "x.com", "continue with x", "sso", "saml", "single sign-on", "passkey", "phone", "mobile"]
BACK = ["back", "cancel", "go back", "previous", "zurück", "abbrechen", "retour", "annuler", "atrás", "volver", "cancelar",
        "voltar", "indietro", "annulla", "terug", "wstecz", "назад", "отмена", "geri", "kembali", "quay lại", "戻る", "返回", "뒤로"]
FORGOT = ["forgot password", "forgot your password", "reset password", "trouble signing in", "can't log in", "forgotten password",
          "passwort vergessen", "mot de passe oublié", "olvidaste tu contraseña", "esqueceu a senha", "password dimenticata",
          "wachtwoord vergeten", "nie pamiętasz hasła", "забыли пароль", "şifremi unuttum", "lupa kata sandi", "quên mật khẩu",
          "パスワードを忘れた", "忘记密码", "비밀번호를 잊으셨나요"]
RESEND = ["resend", "send again", "resend code", "resend email", "send a new code", "didn't get", "didn’t get", "erneut senden",
          "renvoyer", "reenviar", "reinviare", "opnieuw verzenden", "wyślij ponownie", "отправить снова", "tekrar gönder",
          "kirim ulang", "gửi lại", "再送信", "重新发送", "재전송"]

# ---------------------------------------------------------------------------
# What a screen says
# ---------------------------------------------------------------------------

CHECK_EMAIL = ["check your email", "check your inbox", "check your e-mail", "we sent you", "we've sent", "we’ve sent", "we have sent",
               "we just sent", "we emailed", "sent a link", "sent you a link", "verification link", "confirmation link", "magic link",
               "confirm your email", "verify your email", "confirm your e-mail", "click the link", "activate your account",
               "prüfe deine e-mails", "überprüfen sie ihr postfach", "bestätige deine e-mail", "vérifiez votre boîte",
               "consultez vos e-mails", "revisa tu correo", "verifica tu correo", "verifique seu e-mail", "controlla la tua email",
               "проверьте почту", "e-postanızı kontrol edin", "periksa email", "kiểm tra email", "メールを確認", "查看您的邮箱",
               "이메일을 확인"]
CODE = ["enter the code", "enter code", "verification code", "we sent a code", "we sent you a code", "enter the 6-digit",
        "6-digit code", "4-digit code", "8-digit code", "one-time code", "one time code", "one-time password", "otp",
        "security code", "confirmation code", "code we sent", "code sent to", "enter the verification", "bestätigungscode",
        "code eingeben", "code de vérification", "saisissez le code", "código de verificación", "introduce el código",
        "código de confirmação", "codice di verifica", "verificatiecode", "kod weryfikacyjny", "код подтверждения",
        "введите код", "doğrulama kodu", "kode verifikasi", "mã xác minh", "確認コード", "验证码", "인증 코드", "رمز التحقق",
        "सत्यापन कोड"]
PHONE = ["phone number", "mobile number", "cell number", "sms", "text message", "verify your phone", "phone verification",
         "we'll text you", "we will text you", "send a text", "verify by phone", "telefonnummer", "handynummer",
         "numéro de téléphone", "número de teléfono", "número de celular", "número de telemóvel", "numero di telefono",
         "telefoonnummer", "numer telefonu", "номер телефона", "telefon numarası", "nomor telepon", "số điện thoại", "電話番号",
         "手机号", "手機號碼", "전화번호", "رقم الهاتف", "फ़ोन नंबर", "मोबाइल नंबर"]
PAYMENT = ["card number", "credit card", "debit card", "payment method", "payment details", "billing", "cvc", "cvv",
           "expiry date", "expiration date", "add a payment", "kartennummer", "zahlungsmethode", "numéro de carte",
           "moyen de paiement", "número de tarjeta", "método de pago", "número do cartão", "numero della carta",
           "kaartnummer", "numer karty", "номер карты", "kart numarası", "nomor kartu", "số thẻ", "カード番号", "卡号",
           "카드 번호", "رقم البطاقة"]
IDENTITY = ["upload id", "upload your id", "identity document", "verify your identity", "identity verification", "selfie",
            "take a photo of", "passport", "driver's license", "driver’s license", "driving licence", "national id",
            "government id", "id card", "personalausweis", "pièce d'identité", "documento de identidad", "documento de identificação",
            "удостоверение личности", "kimlik", "ktp", "身分証", "身份证", "신분증"]
ALREADY = ["already registered", "already exists", "already in use", "already taken", "already have an account",
           "account already exists", "email is taken", "email address is taken", "an account with this email",
           "email already", "is already associated", "already signed up", "bereits registriert", "bereits vergeben",
           "existe déjà", "déjà utilisé", "ya está registrado", "ya existe", "já está cadastrado", "já existe", "già registrato",
           "al geregistreerd", "już istnieje", "уже зарегистрирован", "уже существует", "zaten kayıtlı", "sudah terdaftar",
           "đã được đăng ký", "既に登録", "已被注册", "已注册", "이미 가입"]
DONE = ["you're all set", "you’re all set", "you are all set", "account created", "account has been created",
        "account is ready", "thanks for signing up", "thank you for signing up", "thanks for registering", "registration complete",
        "registration successful", "successfully registered", "email verified", "email confirmed", "your email has been verified",
        "welcome aboard", "welcome to", "you're in", "you’re in", "konto wurde erstellt", "willkommen bei", "compte a été créé",
        "bienvenue sur", "cuenta ha sido creada", "bienvenido a", "conta foi criada", "bem-vindo ao", "account è stato creato",
        "benvenuto su", "account is aangemaakt", "konto zostało utworzone", "аккаунт создан", "добро пожаловать",
        "hesabınız oluşturuldu", "akun berhasil dibuat", "tài khoản đã được tạo", "登録が完了", "注册成功", "가입이 완료"]
WRONG_PASSWORD = ["incorrect password", "wrong password", "invalid password", "password is incorrect", "invalid email or password",
                  "incorrect email or password", "invalid credentials", "invalid login", "password you entered is incorrect",
                  "falsches passwort", "mot de passe incorrect", "contraseña incorrecta", "senha incorreta", "password errata",
                  "onjuist wachtwoord", "nieprawidłowe hasło", "неверный пароль", "yanlış şifre", "kata sandi salah",
                  "sai mật khẩu", "パスワードが違います", "密码错误", "비밀번호가 올바르지"]
NO_ACCOUNT = ["no account found", "couldn't find your account", "couldn’t find your account", "account doesn't exist",
              "account does not exist", "not registered", "user not found", "no user found", "email not found"]
TAKEN = ["taken", "not available", "unavailable", "already in use", "already exists", "choose another", "try another",
         "is in use", "is already", "vergeben", "nicht verfügbar", "déjà pris", "no disponible", "não disponível", "non disponibile",
         "niet beschikbaar", "zajęta", "занято", "kullanılıyor", "sudah digunakan", "đã được sử dụng", "使用されています", "已被使用", "사용 중"]
BAD_CODE = ["invalid code", "incorrect code", "wrong code", "code is invalid", "code is incorrect", "code has expired",
            "code expired", "expired", "not valid", "doesn't match", "doesn’t match", "ungültiger code", "code invalide",
            "código inválido", "código incorrecto", "codice non valido", "неверный код", "geçersiz kod", "kode salah", "mã không hợp lệ",
            "コードが正しくありません", "验证码错误", "잘못된 코드"]
PASSWORD_RULES = ["at least", "characters", "uppercase", "lowercase", "number", "symbol", "special character", "mindestens",
                  "au moins", "al menos", "pelo menos", "almeno"]
TERMS = ["terms", "privacy", "agree", "accept", "conditions", "policy", "eula", "terms of service", "terms of use",
         "agb", "datenschutz", "einverstanden", "akzeptiere", "conditions générales", "j'accepte", "acepto", "términos",
         "aceito", "termos", "accetto", "termini", "voorwaarden", "akkoord", "regulamin", "akceptuję", "условия", "соглашаюсь",
         "koşullar", "kabul", "syarat", "setuju", "điều khoản", "đồng ý", "利用規約", "同意", "条款", "약관", "동의", "الشروط", "أوافق"]
AGE = ["i am over", "i'm over", "i am at least", "i'm at least", "years or older", "years of age", "18+", "16+", "13+", "of legal age",
       "volljährig", "majeur", "mayor de edad", "maior de idade", "maggiorenne", "meerderjarig", "pełnoletni", "старше 18"]
MARKETING = ["newsletter", "marketing", "offers", "promotions", "promotional", "special offers", "updates", "news", "partners",
             "tips", "product updates", "emails about", "send me", "keep me updated", "keep me informed", "subscribe",
             "angebote", "werbung", "offres", "promociones", "ofertas", "novità", "aanbiedingen", "oferty", "рассылк", "kampanya",
             "penawaran", "khuyến mãi", "お知らせ", "优惠", "광고"]
# The page mentions cookies or consent: only then is the cookie-banner closer used (it takes any dialog's "Got it").
COOKIES = ["cookie", "cookies", "consent", "gdpr", "privacy settings", "privacy preferences", "tracking", "datenschutz",
           "einwilligung", "témoins", "rgpd", "privacidad", "consentimiento", "privacidade", "consentimento", "consenso",
           "toestemming", "zgoda", "prywatność", "куки", "çerez", "kuki", "クッキー", "缓存", "쿠키"]

# A pop-up that only wants an address for mail or a discount: closed, never filled.
NEWSLETTER = ["newsletter", "subscribe", "% off", "discount", "deals", "special offers", "exclusive offers", "join our list",
              "join our mailing list", "mailing list", "stay in the loop", "stay updated", "don't miss", "before you go",
              "first order", "coupon", "abonnieren", "rabatt", "s'abonner", "réduction", "suscríbete", "suscribirse", "descuento",
              "inscreva-se", "desconto", "iscriviti", "sconto", "nieuwsbrief", "korting", "subskrybuj", "rabat", "подпиш", "скидк",
              "abone ol", "indirim", "berlangganan", "diskon", "đăng ký nhận tin", "giảm giá", "メルマガ", "割引", "订阅", "折扣",
              "구독", "할인"]
REFERRAL = ["referral", "referred by", "invite code", "invitation code", "promo code", "promotion code", "coupon", "voucher",
            "discount code", "ref code", "empfehlungscode", "gutschein", "code promo", "parrainage", "código de referido",
            "código promocional", "codice promozionale", "kode referal", "mã giới thiệu", "紹介コード", "邀请码", "추천인"]
ONBOARDING = ["how did you hear", "where did you hear", "what will you use", "what are you using", "what brings you",
              "your role", "what's your role", "what is your role", "company size", "team size", "how many people",
              "tell us about", "what do you do", "your industry", "your goal", "your goals", "what describes you", "personalize",
              "personalise", "pick topics", "choose topics", "your interests", "select interests", "customize your experience",
              "set up your workspace", "name your workspace", "let's set up", "quick questions", "help us"]
PLAN = ["choose a plan", "choose your plan", "select a plan", "select your plan", "pick a plan", "pricing", "per month", "/month",
        "/mo", "billed annually", "billed monthly", "free plan", "starter plan", "pro plan", "plan wählen", "choisir un plan",
        "elige un plan", "escolha um plano"]
FREE_PLAN = ["free", "starter", "basic", "personal", "kostenlos", "gratuit", "gratis", "grátis", "бесплатно", "ücretsiz", "無料", "免费", "무료"]
LOGGED_IN = ["log out", "logout", "sign out", "my account", "account settings", "your account", "my profile", "settings",
             "abmelden", "se déconnecter", "cerrar sesión", "sair", "esci", "uitloggen", "wyloguj", "выйти", "çıkış yap", "keluar",
             "đăng xuất", "ログアウト", "退出", "登出", "로그아웃"]
LOCKED = ["account locked", "account has been locked", "account suspended", "account has been suspended", "account disabled",
          "account has been disabled", "temporarily locked", "banned", "deactivated", "konto gesperrt", "compte suspendu",
          "cuenta suspendida", "conta suspensa", "аккаунт заблокирован"]
TWO_FACTOR = ["authenticator app", "authentication app", "two-factor", "2-step", "two-step", "2fa", "google authenticator",
              "authy", "enter the 6-digit code from", "code from your app"]
TOTP_KEY = ["can't scan", "can’t scan", "cannot scan", "enter this key", "enter the key", "setup key", "secret key",
            "enter manually", "manual entry", "manually enter", "text code", "use this code"]
PREFER_NOT = ["prefer not to say", "rather not say", "prefer not to answer", "not specified", "other", "keine angabe",
              "je préfère ne pas", "prefiero no decir", "prefiro não dizer", "preferisco non", "не указывать"]

# ---------------------------------------------------------------------------
# Fields
# ---------------------------------------------------------------------------

FIELD_WORDS: dict[str, list[str]] = {
    "email": ["email", "e-mail", "mail address", "correo", "courriel", "e-posta", "почта", "邮箱", "電子郵件", "メール", "이메일",
              "البريد", "ईमेल", "surel", "e-postadres"],
    "confirm_email": ["confirm email", "repeat email", "re-enter email", "email again", "retype email", "verify email address",
                      "confirm your email", "e-mail bestätigen", "confirmer l'e-mail", "confirmar correo"],
    "password": ["password", "passwort", "mot de passe", "contraseña", "senha", "palavra-passe", "wachtwoord", "hasło", "пароль",
                 "şifre", "parola", "kata sandi", "mật khẩu", "パスワード", "密码", "密碼", "비밀번호", "كلمة المرور", "पासवर्ड", "salasana",
                 "lösenord", "adgangskode", "passord", "heslo", "jelszó"],
    "confirm_password": ["confirm password", "repeat password", "re-enter password", "retype password", "password again",
                         "verify password", "confirm your password", "passwort bestätigen", "passwort wiederholen",
                         "confirmer le mot de passe", "confirmar contraseña", "repetir contraseña", "confirmar senha",
                         "conferma password", "wachtwoord bevestigen", "powtórz hasło", "подтвердите пароль", "повторите пароль",
                         "şifreyi onayla", "konfirmasi kata sandi", "xác nhận mật khẩu", "パスワード（確認）", "确认密码", "비밀번호 확인"],
    "first_name": ["first name", "given name", "forename", "first", "vorname", "prénom", "nombre", "primeiro nome", "nome",
                   "voornaam", "imię", "имя", "ad", "nama depan", "tên", "名", "이름"],
    "last_name": ["last name", "surname", "family name", "last", "nachname", "nom de famille", "apellido", "apellidos", "sobrenome",
                  "apelido", "cognome", "achternaam", "nazwisko", "фамилия", "soyad", "nama belakang", "họ", "姓", "성"],
    "full_name": ["full name", "your name", "name", "display name", "vollständiger name", "nom complet", "nombre completo",
                  "nome completo", "naam", "imię i nazwisko", "полное имя", "ad soyad", "nama lengkap", "họ và tên", "氏名", "姓名", "이름"],
    "username": ["username", "user name", "user id", "handle", "nickname", "screen name", "login name", "benutzername",
                 "nom d'utilisateur", "nombre de usuario", "nome de usuário", "nome utente", "gebruikersnaam", "nazwa użytkownika",
                 "имя пользователя", "логин", "kullanıcı adı", "nama pengguna", "tên người dùng", "ユーザー名", "用户名", "사용자 이름"],
    "birthday": ["birthday", "date of birth", "birth date", "birthdate", "dob", "born", "geburtsdatum", "geburtstag",
                 "date de naissance", "fecha de nacimiento", "data de nascimento", "data di nascita", "geboortedatum",
                 "data urodzenia", "дата рождения", "doğum tarihi", "tanggal lahir", "ngày sinh", "生年月日", "出生日期", "생년월일"],
    "birth_day": ["day", "tag", "jour", "día", "dia", "giorno", "dag", "dzień", "день", "gün", "hari", "ngày", "日", "일"],
    "birth_month": ["month", "monat", "mois", "mes", "mês", "mese", "maand", "miesiąc", "месяц", "ay", "bulan", "tháng", "月", "월"],
    "birth_year": ["year", "jahr", "année", "año", "ano", "anno", "jaar", "rok", "год", "yıl", "tahun", "năm", "年", "년"],
    "country": ["country", "region", "country/region", "land", "pays", "país", "paese", "kraj", "страна", "ülke", "negara",
                "quốc gia", "国", "国家", "국가", "الدولة", "देश"],
    "phone": ["phone", "mobile", "cell", "telephone", "tel", "telefon", "téléphone", "teléfono", "telefone", "telefono",
              "телефон", "nomor hp", "điện thoại", "電話", "手机", "전화", "هاتف", "फ़ोन", "मोबाइल"],
    "code": ["code", "otp", "verification", "one-time", "pin", "token", "passcode", "código", "codice", "kod", "код", "kode",
             "mã", "コード", "验证码", "코드", "رمز"],
    "gender": ["gender", "sex", "geschlecht", "genre", "sexe", "género", "gênero", "sesso", "geslacht", "płeć", "пол", "cinsiyet",
               "jenis kelamin", "giới tính", "性別", "性别", "성별"],
    "company": ["company", "organization", "organisation", "business name", "workspace", "team name", "firma", "unternehmen",
                "entreprise", "empresa", "azienda", "bedrijf", "компания"],
    "address": ["address", "street", "city", "zip", "postal", "postcode", "state", "province", "adresse", "straße", "ville",
                "dirección", "endereço", "indirizzo", "adres", "адрес"],
}


def norm(text: str | None) -> str:
    """Lower case, one space between words, typographic quotes as plain ones; accents kept."""
    t = unicodedata.normalize("NFC", str(text or "")).lower()
    t = t.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"').replace(" ", " ")
    return re.sub(r"\s+", " ", t).strip()


_LATIN = re.compile(r"^[a-z0-9 '\-./+]+$")


def has(text: str | None, phrases: Iterable[str]) -> str | None:
    """The first phrase found in `text`, or None. Latin words must stand whole; other scripts may sit anywhere."""
    t = norm(text)
    if not t:
        return None
    for p in phrases:
        p = norm(p)
        if not p:
            continue
        if _LATIN.match(p):
            if re.search(r"(?<![a-z0-9])" + re.escape(p) + r"(?![a-z0-9])", t):
                return p
        elif p in t:
            return p
    return None


def is_exactly(text: str | None, phrases: Iterable[str]) -> bool:
    """`text` is one of the phrases (a button's whole label), give or take punctuation and arrows round it."""
    t = re.sub(r"^[\s\W_]+|[\s\W_]+$", "", norm(text)) if norm(text) not in ("×", "✕", "✖") else norm(text)
    return any(t == norm(p) for p in phrases)


def starts(text: str | None, phrases: Iterable[str]) -> bool:
    t = norm(text)
    return any(t.startswith(norm(p)) for p in phrases if norm(p))
