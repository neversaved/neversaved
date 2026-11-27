// English / Arabic for NeverSaved. English is the source text in the HTML and app.js; Arabic comes from the
// dictionary below, and any missing key falls back to English. Runs in <head>, before the first paint, so the
// page direction (rtl/ltr) is right from the start. The choice lives in sessionStorage only (this tab, never saved).
(function () {
  'use strict';
  var KEY = 'neversaved.lang';
  var root = document.documentElement;

  var AR = {
    // ---- shared / index: header, create
    'meta.title': 'NeverSaved · هيا نتحدث',
    'hdr.tag': 'مشفّر · مجهول · مؤقت',
    'c.kicker': 'غرفة جديدة',
    'h.ghost': 'محادثات خاصة تختفي بلا أثر.',
    'h.midnight': 'تحدّث بحرّية، ولا تترك أثرًا.',
    'h.terminal': 'افتح غرفة تنسى كل شيء.',
    'pulse.t': 'أشخاص يتحدثون الآن · لا شيء يُحفظ',
    'c.lede': 'بلا حسابات. بلا سجلات. تُقفل رسائلك داخل متصفحك قبل أن تغادره. الخادم لا يرى سوى رموز مبهمة، وعندما تنتهي الغرفة تختفي كل آثارها.',
    'c.invites': 'الدعوات',
    'c.fewer': 'دعوات أقل',
    'c.more': 'دعوات أكثر',
    'c.invites.s': 'كل انضمام يستهلك دعوة، حتى لو انضم الشخص نفسه مرتين. والمغادرة لا تُعيدها.',
    'c.ttl': 'تختفي الرسائل بعد',
    'ttl.30': '30 ث',
    'ttl.60': '1 د',
    'ttl.300': '5 د',
    'ttl.0': 'نهاية الغرفة',
    'c.links': 'روابط الدعوة',
    'c.shared': 'رابط واحد مشترك',
    'c.single': 'رابط لكل شخص',
    'c.life': 'تدمّر الغرفة نفسها بعد',
    'life.15': '15 د',
    'life.60': '1 س',
    'life.360': '6 س',
    'life.0': '24 س كحد أقصى',
    'c.approve': 'اسألني قبل أن ينضم أي شخص',
    'c.approve.s': 'سيصلك طلب لكل من يطرق الباب، وتختار السماح أو الرفض.',
    'c.gen': 'إنشاء المفتاح',
    'f.1': '256 بت',
    'f.1s': 'مفتاح يُنشأ على جهازك',
    'f.2s': 'رسائل مخزّنة، على الإطلاق',
    'f.3': '5 دقائق',
    'f.3s': 'بعد خروج آخر شخص تُمحى الغرفة',
    'nav.how': 'كيف يعمل',
    'nav.verify': 'تحقّق من الشيفرة',
    'nav.transparency': 'الشفافية',
    'nav.home': 'افتح غرفة',

    // ---- share / join
    's.kicker': 'تم إنشاء المفتاح',
    's.h1': 'مرّره بهدوء.',
    's.lede': 'أرسل هذا الرابط بشكل خاص. يعمل إلى أن تنفد الدعوات، ثم يُدمَّر.',
    'card.t': 'هيا نتحدث',
    'card.s': 'مجهول · مشفّر · لا شيء يُحفظ',
    's.warn1': 'أرسل الروابط فقط عبر تطبيقات مشفّرة بين الطرفين (Signal وWhatsApp وiMessage) أو اعرض رمز QR على الشخص وجهًا لوجه. الجزء الذي يأتي بعد',
    's.warn2': 'هو المفتاح: لا يصل أبدًا إلى خادمنا، ولا يحتفظ به إلا هذا التبويب إلى أن تغادر.',
    's.enter': 'ادخل الغرفة',
    'j.h1': 'هناك من يريد التحدث إليك.',
    'j.lede': 'ستحصل على اسم عشوائي. لا شيء يدل على هويتك.',
    'j.r1': 'الانضمام يستهلك دعوة واحدة.',
    'j.r2': 'إذا غادرت أو أغلقت التبويب فلن تستطيع العودة.',
    'j.r3': 'لا يمكن منع لقطات الشاشة بالكامل داخل المتصفح. افترض أن أي شيء ترسله قد يُلتقط.',
    'j.btn': 'انضمام',
    'j.wait': 'بانتظار أن يسمح لك المضيف بالدخول…',

    // ---- room
    'r.fp.title': 'يجب أن يرى الجميع الرمز نفسه. قارنوه بالصوت.',
    'r.key': 'المفتاح',
    'r.invite': 'دعوة ·',
    'r.panic': 'طوارئ',
    'r.panic.title': 'طوارئ: امسح الشاشة وغادر فورًا (أو اضغط Esc مرتين)',
    'r.leave': 'مغادرة',
    'r.destroy': 'تدمير',
    'r.reconnect': 'انقطع الاتصال. جارٍ إعادة الاتصال…',
    'r.rec.hint': 'تسجيل · الحد الأقصى دقيقة واحدة',
    'r.cancel': 'إلغاء',
    'r.send': 'إرسال',
    'r.emoji': 'الرموز التعبيرية',
    'r.photo': 'إرسال صورة',
    'r.voice': 'تسجيل رسالة صوتية',
    'r.msg.aria': 'الرسالة',
    'r.you': 'أنت',
    'r.shot': 'لا يمكن منع لقطات الشاشة بالكامل داخل المتصفح.',
    'e.kicker': 'انقطع الاتصال',
    'e.new': 'افتح غرفة جديدة',
    'sh.1': 'مخفي أثناء غيابك',
    'sh.2': 'انقر أو المس للعودة',

    // ---- app.js messages
    'mode.light': 'التبديل إلى الوضع الفاتح',
    'mode.dark': 'التبديل إلى الوضع الداكن',
    'ph.msg': 'رسالة مشفّرة…',
    'ph.securing': 'جارٍ تأمين الغرفة…',
    'end.broken.t': 'الرابط معطوب.',
    'end.nokey.x': 'هذا الرابط ينقصه المفتاح. اطلب الرابط كاملًا، بما في ذلك كل ما بعد علامة #.',
    'end.open.x': 'تعذّر فتح هذا الرابط.',
    'mode.hint.single': 'رابط مستقل لكل شخص. كل رابط يعمل مرة واحدة، ويمكنك إلغاء أي منها.',
    'mode.hint.shared': 'رابط واحد للجميع. كل انضمام يستهلك دعوة واحدة.',
    'err.slow': 'أُنشئت غرف كثيرة من هنا. انتظر بضع دقائق.',
    'err.open': 'تعذّر فتح غرفة. حاول مرة أخرى.',
    'err.generic': 'حدث خطأ ما.',
    'link.n': 'الرابط {n} · يعمل مرة واحدة',
    'link.shared': 'رابط مشترك',
    'btn.copy': 'نسخ',
    'btn.qr': 'رمز QR',
    'btn.share': 'مشاركة…',
    'share.title': 'هيا نتحدث',
    'share.text': 'هيا نتحدث على NeverSaved. مجهول ومشفّر ولا شيء يُحفظ.',
    'btn.cancel.link': 'إلغاء الرابط',
    'link.none': 'لا توجد روابط دعوة متبقية.',
    'copied': 'تم النسخ',
    'copy.ctrl': 'اضغط Ctrl+C',
    'qr.long': 'هذا الرابط أطول من أن يتّسع في رمز QR.',
    'qr.t': 'امسح للانضمام',
    'qr.x': 'اعرض هذا على شخص بجانبك. كاميرا هاتفه تفتح الدعوة مباشرة، فلا يمر الرابط عبر أي تطبيق محادثة.',
    'btn.done': 'تم',
    'sys.cancel.one': 'أُلغي هذا الرابط. لا يستطيع أحد استخدامه الآن.',
    'sys.cancel.shared': 'أُلغي الرابط المشترك. لا يستطيع أحد آخر الانضمام به.',
    'err.reach': 'تعذّر الوصول إلى الغرفة. تحقق من اتصالك وحاول مرة أخرى.',
    'end.conn.t': 'تعذّر الاتصال.',
    'end.conn.x': 'انقطع الاتصال قبل أن تدخل. إذا كنت أنت من فتح هذه الغرفة، فقد يكون رابط المالك استُخدم من قبل. افتح غرفة جديدة.',
    'end.lost.t': 'انقطع الاتصال.',
    'end.lost.x': 'غبت لفترة طويلة وفقدت مقعدك. الغرفة ما زالت مغلقة بإحكام، لكنك لا تستطيع العودة إليها.',
    'sys.join': 'انضمّ {name}.',
    'sys.drop': 'انقطع اتصال {name} وغادر.',
    'sys.left': 'غادر {name}.',
    'sys.nodecrypt': 'وصلت رسالة تعذّر فك تشفيرها.',
    'sys.nodecrypt.photo': 'وصلت صورة تعذّر فك تشفيرها.',
    'unverified': '{name} ⚠ غير موثّق',
    'sys.slow': 'مهلًا، أبطئ قليلًا.',
    'sys.big': 'كان حجمه كبيرًا جدًا ولم يُرسَل.',
    'end.gone.t': 'لا مدخل.',
    'end.gone.x': 'هذه الدعوة استُهلكت، أو لم تعد الغرفة موجودة. في الحالتين، لم يبقَ شيء لتفتحه.',
    'end.seat.t': 'تم تحرير المقعد.',
    'end.seat.x': 'لقد غادرت هذه الغرفة فلا يمكنك العودة. وهذا هو المقصود.',
    'end.denied.t': 'لم يُسمح لك بالدخول.',
    'end.denied.x': 'لم يسمح لك المضيف بالدخول. ولم يُحتفظ بأي شيء عنك.',
    'end.timeout.t': 'لا رد.',
    'end.timeout.x': 'لم يردّ المضيف خلال 3 دقائق. اطلب منه دعوة جديدة.',
    'end.nohost.t': 'المضيف غير موجود.',
    'end.nohost.x': 'تحتاج هذه الغرفة إلى أن يسمح المضيف للناس بالدخول، والمضيف ليس في الغرفة.',
    'end.busy.t': 'الانتظار مزدحم.',
    'end.busy.x': 'هناك عدة أشخاص ينتظرون الدخول بالفعل. جرّب مرة أخرى بعد دقيقة.',
    'sys.forbidden': 'هذا الإجراء للمضيف فقط.',
    'end.broke.t': 'حدث خلل.',
    'end.broke.x': 'تم رفض الاتصال.',
    'end.destroyed.t': 'تم التدمير.',
    'end.destroyed.x': 'أحرق المالك الغرفة. فُصل الجميع ومُسح كل شيء.',
    'end.gone.t2': 'اختفت.',
    'end.expired.x': 'ظلت الغرفة فارغة 5 دقائق ثم مُحيت.',
    'end.life.t': 'انتهى الوقت.',
    'end.life.x': 'بلغت الغرفة موعد تدميرها الذاتي ومُسحت.',
    'end.moved.t': 'فُتحت في مكان آخر.',
    'end.moved.x': 'استُلم هذا المقعد في تبويب آخر.',
    'end.over.x': 'انتهت الغرفة.',
    'knock.slot': 'شخص يملك الرابط {n} يريد الانضمام.',
    'knock.one': 'شخص يريد الانضمام.',
    'btn.deny': 'رفض',
    'btn.allow': 'سماح',
    'timer': 'تدمير ذاتي بعد {t}',
    'sys.sealed': 'تم إغلاق الغرفة بإحكام. أنت {name}. الرسائل مشفّرة بين الطرفين، ولا شيء يُخزَّن.',
    'sys.here': 'الحاضرون: {names}.',
    'sep': '، ',
    'sys.reconnected': 'عاد الاتصال.',
    'ttl.after': 'تختفي الرسائل بعد {t}',
    'unit.s': '{n} ث',
    'unit.m': '{n} د',
    'ttl.end': 'تبقى الرسائل حتى تنتهي الغرفة',
    'count.here': '{n} في الغرفة',
    'you': ' (أنت)',
    'photo.sent': 'أُرسلت صورة تُعرض مرة واحدة.',
    'photo.once': 'صورة تُعرض مرة واحدة · المس لفتحها',
    'photo.viewed': 'تمت مشاهدة الصورة. واختفت.',
    'photo.alt': 'صورة',
    'sys.notconn': 'لا يوجد اتصال. لم تُرسل رسالتك.',
    'sys.securing': 'ما زلنا نؤمّن الغرفة. حاول بعد لحظة.',
    'sys.toolong': 'الرسالة طويلة جدًا. جرّب تقسيمها.',
    'sys.notconn.photo': 'لا يوجد اتصال. لم تُرسل صورتك.',
    'ps.check': 'جارٍ فحص البيانات المخفية…',
    'ps.remove': 'جارٍ إزالة الموقع والبيانات المخفية…',
    'err.read': 'تعذّرت قراءة هذه الصورة. جرّب صورة JPEG أو PNG.',
    'photo.preview': 'معاينة الصورة',
    'photo.viewonce': 'تُعرض مرة واحدة (تُفتح لمدة 10 ثوانٍ ثم تختفي)',
    'photo.ask.t': 'إرسال هذه الصورة؟',
    'photo.ask.x': 'تُشفَّر على جهازك قبل أن تُرسل.',
    'btn.send': 'إرسال',
    'ps.enc': 'جارٍ التشفير…',
    'sys.securing.photo': 'ما زلنا نؤمّن الغرفة. لم تُرسل صورتك.',
    'sys.photo.big': 'هذه الصورة أكبر من أن تُرسل.',
    'sys.drop.photo': 'انقطع الاتصال. لم تُرسل صورتك.',
    'voice.unsupported': 'الرسائل الصوتية غير مدعومة في هذا المتصفح.',
    'voice.mic': 'الوصول إلى الميكروفون محظور. اسمح به لهذا الموقع لتتمكن من إرسال رسائل صوتية.',
    'voice.format': 'يسجّل هذا المتصفح بصيغة لا يمكن إرسالها.',
    'voice.empty': 'كانت الرسالة الصوتية فارغة.',
    'sys.securing.voice': 'ما زلنا نؤمّن الغرفة. لم تُرسل رسالتك الصوتية.',
    'voice.long': 'الرسالة الصوتية طويلة جدًا.',
    'sys.drop.voice': 'انقطع الاتصال. لم تُرسل رسالتك الصوتية.',
    'scrub.gps': 'الموقع (GPS)',
    'scrub.device': 'طراز الهاتف أو الكاميرا',
    'scrub.date': 'تاريخ ووقت التقاط الصورة',
    'scrub.software': 'تفاصيل تطبيق التعديل',
    'scrub.exif': 'إعدادات الكاميرا',
    'scrub.comment': 'تعليقات مخفية',
    'scrub.extra': 'بيانات مخفية أخرى',
    'scrub.unknown': 'أي بيانات مخفية يمكن أن يحملها هذا النوع من الملفات',
    'scrub.removed': 'أُزيل قبل الإرسال',
    'scrub.none': 'لم نجد بيانات مخفية',
    'scrub.resaved': 'أُعيد حفظها نظيفة على أي حال',
    'err.notimage': 'هذا الملف ليس صورة.',
    'err.gifbig': 'هذه الصورة المتحركة (GIF) أكبر من 1 ميغابايت. جرّب أصغر منها.',
    'err.gifread': 'تعذّرت قراءة هذه الصورة المتحركة (GIF).',
    'err.imgtype': 'نوع الصورة هذا غير مدعوم هنا. جرّب JPEG أو PNG.',
    'err.detailed': 'هذه الصورة عالية التفاصيل لدرجة لا تسمح بإرسالها. جرّب أصغر منها.',
    'err.prepare': 'تعذّر تجهيز هذه الصورة.',
    'leave.t': 'مغادرة الغرفة؟',
    'leave.x.owner': 'لن تستطيع العودة، وستفقد صلاحية تدمير الغرفة. ستُمحى الغرفة بعد 5 دقائق من خروج آخر شخص.',
    'leave.x': 'لن تستطيع العودة. وللعودة ستحتاج إلى دعوة جديدة.',
    'btn.leave': 'مغادرة',
    'end.left.t': 'غادرت.',
    'end.left.x': 'تم تحرير مقعدك. لم يُحفظ شيء مما رأيته هنا، لا على جهازك ولا على الخادم.',
    'destroy.t': 'تدمير هذه الغرفة؟',
    'destroy.x': 'سيُفصل الجميع الآن وتُمحى الغرفة من الخادم. لا يمكن التراجع عن هذا.',
    'btn.destroy': 'تدمير',
    'inv.left.one': 'بقيت دعوة واحدة',
    'inv.left.many': 'بقيت {n} دعوات',
    'inv.x.single': 'كل رابط يعمل مرة واحدة. ألغِ أي رابط لا تريد استخدامه بعد الآن.',
    'inv.x.shared': 'الرابط نفسه كما كان. كل انضمام يستهلك دعوة واحدة.',
    'fp.t': 'بصمة مفتاح الغرفة',
    'fp.x': 'يجب أن يرى كل من في الغرفة {fp}. قارنوه بالصوت أو عبر قناة أخرى. فإن اختلف، فهذا يعني أن أحدهم يملك رابطًا مختلفًا.',
    'btn.ok': 'حسنًا',

    // ---- /how
    'how.t': 'كيف يعمل NeverSaved',
    'how.title': 'كيف يعمل NeverSaved',
    'how.intro': 'كلام بسيط بلا مصطلحات معقّدة. هذا ما يحدث لرسائلك، وما لا يحدث.',
    'how.promise.h': 'الوعد',
    'how.promise.p': 'وحدهم من في الغرفة يستطيعون قراءة الرسائل، وعندما تنتهي الغرفة تختفي كل آثارها.',
    'how.diagram.h': 'الصورة',
    'dg.t': 'كيف تنتقل الرسالة',
    'dg.d': 'تنتقل الرسالة من جهازك عبر خادم NeverSaved، الذي لا يرى سوى رموز مبهمة، إلى جهاز الطرف الآخر. أما المفتاح فيسافر منفصلًا داخل الرابط، ولا يمر بالخادم أبدًا.',
    'dg.you': 'جهازك',
    'dg.lock': 'يقفل الرسالة',
    'dg.srv': 'خادمنا',
    'dg.noise': 'يرى رموزًا مبهمة',
    'dg.them': 'جهازهم',
    'dg.unlock': 'يفتح الرسالة',
    'dg.key': 'المفتاح، داخل الرابط بعد علامة "#"',
    'dg.key2': 'ينتقل من شخص إلى شخص، ولا يمر عبرنا أبدًا.',
    'how.diagram.cap': 'القفل والمفتاح يسلكان طريقين مختلفين. الخادم لا ينقل إلا الجزء المقفل.',
    'how.cant.h': 'ما لا نستطيع رؤيته',
    'how.cant.p1': 'يُنشأ مفتاح الغرفة في متصفح من أنشأ الغرفة، ولا ينتقل إلا في الجزء الذي يلي علامة "#" في الرابط، وهو جزء لا ترسله المتصفحات إلى أي خادم. لذلك لا يصلنا المفتاح أبدًا.',
    'how.cant.p2': 'تُقفل الرسائل والصور والرسائل الصوتية داخل متصفحك (بتشفير AES-256-GCM) قبل أن تغادره. ويحصل كل شخص على زوج مفاتيح خاص به، ويتغيّر مفتاح الرسائل في الغرفة كلما انضم أحد أو غادر. فمن يغادر لا يستطيع قراءة ما يأتي بعده، ولا يمكن قراءة الحركة المسجّلة لاحقًا حتى لو تسرّب الرابط.',
    'how.cant.p3': 'لا توجد حسابات. تحصل على اسم عشوائي مثل "Amber Fox".',
    'how.can.h': 'ما نستطيع رؤيته، بصراحة',
    'how.can.p1': 'يمرّر الخادم بيانات مبهمة ويحتفظ بكل شيء في الذاكرة فقط. لا يكتب شيئًا على القرص، ولا يحتفظ بسجلات لعناوين IP أو الأسماء أو الرسائل.',
    'how.can.p2': 'نعم، يرى الخادم عنوان IP الذي يأتي منه اتصالك طوال فترة اتصالك، لكنه لا يخزّنه. إن كان هذا يهمّك فاستخدم Tor أو VPN.',
    'how.invites.h': 'الدعوات',
    'how.invites.p': 'كل انضمام يستهلك دعوة. يمكن أن تكون الروابط لمرة واحدة لكل شخص، ويمكن للمضيف أن يشترط موافقته ("اطرق الباب للدخول") قبل أن يدخل أي أحد.',
    'how.photos.h': 'الصور',
    'how.photos.p': 'قبل أن تُقفل الصورة وتُرسل، يُعاد حفظها على جهازك. وهذا يزيل الموقع وطراز الكاميرا والتاريخ وسائر البيانات المخفية داخل الملف.',
    'how.gone.h': 'متى تختفي الغرف',
    'how.gone.l1': 'بعد 5 دقائق من خروج آخر شخص.',
    'how.gone.l2': 'بعد 24 ساعة كحد أقصى.',
    'how.gone.l3': 'فورًا، عندما يدمّر المضيف الغرفة.',
    'how.gone.p': 'زر الطوارئ: اضغط Esc مرتين لمسح شاشتك والمغادرة.',
    'how.limits.h': 'حدود نصارحك بها',
    'how.limits.l1': 'أي شخص في الغرفة يستطيع تصوير شاشته أو التقاط لقطة لها.',
    'how.limits.l2': 'يرى الخادم عناوين IP للمتصلين (دون تخزينها). استخدم Tor أو VPN إن أردت إخفاءها.',
    'how.limits.l3a': 'هذا تطبيق ويب، فأنت تثق بالشيفرة التي نقدّمها. وبصمة هذه الشيفرة منشورة في',
    'how.limits.l3b': 'صفحة التحقق',
    'how.limits.l3c': 'لتتأكد منها بنفسك.',
    'how.limits.l4': 'شارك روابط الدعوة فقط عبر تطبيقات مشفّرة بين الطرفين: Signal أو WhatsApp أو iMessage أو المحادثات السرية في Telegram.',
    'how.nav.verify': 'تحقّق من الشيفرة',
    'how.nav.tr': 'الشفافية',
    'how.nav.home': 'العودة إلى NeverSaved',

    // ---- /transparency
    'tr.t': 'NeverSaved · الشفافية',
    'tr.title': 'الشفافية',
    'tr.intro': 'ما الموجود، وكيف تتحقق منه، وما الذي سنخبرك به لو تغيّر الأمر.',
    'tr.data.h': 'ما البيانات الموجودة',
    'tr.data.p1': 'لا شيء مخزّن. لا توجد حسابات. يحتفظ الخادم بالغرف في الذاكرة فقط، ولا يكتب شيئًا على القرص، ولا يحتفظ بسجلات لعناوين IP أو الأسماء أو الرسائل.',
    'tr.data.p2': 'ما يمرّره الخادم هو بيانات مبهمة لا يستطيع قراءتها. وتُمحى الغرف بعد 5 دقائق من خروج آخر شخص، أو بعد 24 ساعة كحد أقصى، أو فورًا عندما يدمّرها المضيف.',
    'tr.verify.h': 'كيف تتحقق من الشيفرة',
    'tr.verify.p1': 'NeverSaved تطبيق ويب، فأنت تثق بالشيفرة التي نقدّمها. وبصمة هذه الشيفرة منشورة في',
    'tr.verify.p2': 'صفحة التحقق',
    'tr.verify.p3': '، لتتأكد أن ما يشغّله متصفحك هو نفسه ما نشرناه.',
    'tr.canary.h': 'كناري الأمر القضائي',
    'tr.canary.what': 'الكناري بيان نتعهّد بإعادة نشره وفق جدول زمني. فإذا أُجبرت جهة ما على تسليم بيانات ومُنعت من الإفصاح عن ذلك، فلا يمكنها أن تُبقي البيان قائمًا بصدق. فإن اختفى البيان أو توقّف تحديثه، فهذه إشارتك.',
    'tr.canary.flag': 'نموذج — غير مفعّل حتى يملأ المالك هذا البيان ويؤرّخه',
    'tr.canary.s1': 'اعتبارًا من [التاريخ]، لم تتلقَّ NeverSaved أي خطابات أمن قومي أو أوامر حظر نشر أو أوامر قضائية للحصول على بيانات المستخدمين.',
    'tr.canary.s2': 'سيُحدَّث هذا البيان قبل [تاريخ التحديث القادم].',
    'tr.canary.s3': 'وإن لم يُحدَّث بحلول ذلك الموعد، فافترض أنه لم يعد صحيحًا.',
    'tr.nav.verify': 'تحقّق من الشيفرة',
    'tr.nav.how': 'كيف يعمل',
    'tr.nav.home': 'العودة إلى NeverSaved',

    // ---- /verify
    'verify.t': 'تحقّق من الشيفرة · NeverSaved',
    'verify.title': 'تحقّق من الشيفرة',
    'verify.lede': 'مع أي موقع مشفّر، أنت تثق بالشيفرة التي يرسلها إليك. هذه البصمات تتيح لأي شخص أن يتأكد من أن ما يرسله هذا الخادم هو بالضبط الشيفرة المنشورة، دون أي تعديل.',
    'verify.release': 'رمز الإصدار',
    'verify.how': 'كيف تتحقق',
    'verify.s1': 'قارن رمز الإصدار أعلاه بالرمز المذكور لهذه النسخة في الشيفرة المصدرية المنشورة.',
    'verify.s2a': 'أو نزّل الشيفرة المصدرية، وشغّل',
    'verify.s2b': '، ثم قارن كل سطر أدناه.',
    'verify.file': 'الملف',
    'verify.s3': 'كما يفحص متصفحك كل ملف سكربت وتنسيق مقابل قفل مضمّن في الصفحة، ويرفض تشغيل أي شيء جرى تغييره.',
    'verify.s4': 'مهم: هذه الصفحة تأتي من الخادم نفسه، لذا يمكن لخادم غير أمين أن يعرض أرقاماً مزيّفة متطابقة. لا يكون للفحص معنى إلا عند مقارنته برمز الإصدار المنشور في مكان آخر، مثل الشيفرة المصدرية العامة.'
  };
  var DICT = { ar: AR };

  // ---- choose the language: ?lang= wins, then this tab's choice, then the browser's language
  function detect() {
    try {
      var q = new URLSearchParams(location.search).get('lang');
      if (q === 'ar' || q === 'en') sessionStorage.setItem(KEY, q);
      var saved = sessionStorage.getItem(KEY);
      if (saved === 'ar' || saved === 'en') return saved;
    } catch (e) { /* storage blocked: fall through */ }
    return String(navigator.language || '').toLowerCase().indexOf('ar') === 0 ? 'ar' : 'en';
  }

  var lang = detect();

  function paintDoc() {
    root.setAttribute('lang', lang);
    root.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  }
  paintDoc();
  // Until the Arabic text is in, keep the page hidden so English never flashes (style.css hides it; removed in apply).
  if (lang === 'ar') {
    root.setAttribute('data-i18n-wait', '');
    setTimeout(function () { root.removeAttribute('data-i18n-wait'); }, 1500);
  }

  // Names, codes and times are left-to-right text inside an Arabic sentence: isolate them so punctuation stays put.
  function iso(v) {
    var s = String(v);
    return /[A-Za-z:\/#]/.test(s) ? '\u2068' + s + '\u2069' : s;
  }

  function t(key, english, vars) {
    var d = DICT[lang];
    var s = d && Object.prototype.hasOwnProperty.call(d, key) ? d[key] : english;
    if (vars) {
      s = String(s).replace(/\{(\w+)\}/g, function (m, n) {
        if (!(n in vars)) return m;
        return lang === 'ar' ? iso(vars[n]) : String(vars[n]);
      });
    }
    return s;
  }

  // Fills every data-i18n (text), -placeholder, -aria and -title element. The English original is remembered on
  // first sight so switching back works without reloading.
  function apply(scope) {
    var r = scope || document;
    var list = r.querySelectorAll('[data-i18n],[data-i18n-placeholder],[data-i18n-aria],[data-i18n-title]');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var k = el.getAttribute('data-i18n');
      if (k) {
        if (el.__en === undefined) el.__en = el.textContent;
        el.textContent = t(k, el.__en);
        if (el.classList.contains('scramble')) el.dataset.text = el.textContent;
      }
      k = el.getAttribute('data-i18n-placeholder');
      if (k) {
        if (el.__enPh === undefined) el.__enPh = el.getAttribute('placeholder') || '';
        el.setAttribute('placeholder', t(k, el.__enPh));
      }
      k = el.getAttribute('data-i18n-aria');
      if (k) {
        if (el.__enAria === undefined) el.__enAria = el.getAttribute('aria-label') || '';
        el.setAttribute('aria-label', t(k, el.__enAria));
      }
      k = el.getAttribute('data-i18n-title');
      if (k) {
        if (el.__enTitle === undefined) el.__enTitle = el.getAttribute('title') || '';
        el.setAttribute('title', t(k, el.__enTitle));
      }
    }
    var tg = r.querySelectorAll('[data-lang-toggle]');
    for (var j = 0; j < tg.length; j++) {
      tg[j].textContent = lang === 'ar' ? 'EN' : 'ع';
      tg[j].setAttribute('aria-label', lang === 'ar' ? 'التبديل إلى الإنجليزية' : 'Switch to Arabic');
      tg[j].setAttribute('lang', lang === 'ar' ? 'en' : 'ar');
    }
    root.removeAttribute('data-i18n-wait');
  }

  function set(next) {
    if (next !== 'ar' && next !== 'en') return;
    lang = next;
    try { sessionStorage.setItem(KEY, lang); } catch (e) { /* this tab only; ignore */ }
    paintDoc();
    api.lang = lang;
    apply(document);
    window.dispatchEvent(new Event('nsi18n'));
  }

  var api = { lang: lang, t: t, apply: apply, set: set };
  window.NSI18N = api;

  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-lang-toggle]');
    if (b) set(lang === 'ar' ? 'en' : 'ar');
  });
  document.addEventListener('DOMContentLoaded', function () { apply(document); });
})();
