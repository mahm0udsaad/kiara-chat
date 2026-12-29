/**
 * The salon's service names in every language its specialists read.
 *
 * Service names used to depend on a live translation that times out: about a
 * third of the dispatches in December 2026 reached a specialist with the
 * services still in Arabic. The names barely change, so they are written down
 * here and the live call is left for what is new: the employee's own note, or
 * a service added to Rekaz after this list was made (the preview says so).
 *
 * To add a service, add a row: Arabic as in Rekaz, then en, id, fil, ru, am.
 * Emoji, dashes, spacing, tatweel and hamza differences do not matter.
 */
export type GlossaryLanguage = "en" | "id" | "fil" | "ru" | "am";

const COLUMNS: GlossaryLanguage[] = ["en", "id", "fil", "ru", "am"];

type Row = [ar: string, en: string, id: string, fil: string, ru: string, am: string];

const ROWS: Row[] = [
  // Pedicure, manicure and nails
  ["بديكير و مناكير كلاسيكي", "Classic pedicure & manicure", "Pedikur & manikur klasik", "Classic na pedicure at manicure", "Классический педикюр и маникюр", "ክላሲክ ፔዲኪዩር እና ማኒኪዩር"],
  ["بديكير و مناكير سبيشال", "Special pedicure & manicure", "Pedikur & manikur spesial", "Special na pedicure at manicure", "Специальный педикюр и маникюр", "ስፔሻል ፔዲኪዩር እና ማኒኪዩር"],
  ["بديكير ومناكير vip - مجموعه جيلا", "VIP pedicure & manicure (Gella collection)", "Pedikur & manikur VIP (koleksi Gella)", "VIP na pedicure at manicure (Gella collection)", "VIP педикюр и маникюр (коллекция Gella)", "VIP ፔዲኪዩር እና ማኒኪዩር (Gella ስብስብ)"],
  ["بديكير ومناكير اطفال", "Kids' pedicure & manicure", "Pedikur & manikur anak", "Pedicure at manicure para sa bata", "Детский педикюр и маникюр", "የልጆች ፔዲኪዩር እና ማኒኪዩር"],
  ["بكج البديكير والمناكير للكبلز", "Couples' pedicure & manicure package", "Paket pedikur & manikur untuk pasangan", "Pedicure at manicure package para sa magkapareha", "Пакет «педикюр и маникюр для пары»", "የጥንዶች ፔዲኪዩር እና ማኒኪዩር ፓኬጅ"],
  ["بديكير الأرجل", "Foot pedicure", "Pedikur kaki", "Pedicure sa paa", "Педикюр ног", "የእግር ፔዲኪዩር"],
  ["بديكير اليد Manicure", "Manicure (hands)", "Manikur (tangan)", "Manicure (kamay)", "Маникюр (руки)", "ማኒኪዩር (እጅ)"],
  ["بدكير قدم او يد", "Pedicure or manicure (feet or hands)", "Pedikur atau manikur (kaki atau tangan)", "Pedicure o manicure (paa o kamay)", "Педикюр или маникюр (ноги или руки)", "ፔዲኪዩር ወይም ማኒኪዩር (እግር ወይም እጅ)"],
  ["تركيب أظافر مع خدمه البدكير", "Press-on nails with the pedicure service", "Pasang kuku palsu bersama layanan pedikur", "Paglalagay ng artificial nails kasama ng pedicure", "Накладные ногти вместе с педикюром", "ከፔዲኪዩር ጋር ሰው ሰራሽ ጥፍር መግጠም"],
  ["تركيب الأظافر", "Nail application", "Pemasangan kuku", "Paglalagay ng kuko", "Установка ногтей", "ጥፍር መግጠም"],
  ["تركيب أظافر جاهزه", "Ready-made (press-on) nails", "Pasang kuku palsu siap pakai", "Paglalagay ng press-on nails", "Накладные ногти (готовые)", "ዝግጁ ሰው ሰራሽ ጥፍር መግጠም"],
  ["تركيب اظافر اطفال", "Kids' nail application", "Pasang kuku untuk anak", "Paglalagay ng kuko para sa bata", "Накладные ногти для детей", "የልጆች ጥፍር መግጠም"],
  ["أظافر اطفال", "Kids' nails", "Kuku anak", "Kuko ng bata", "Детские ногти", "የልጆች ጥፍር"],
  ["بياب اظافر | BIAB Nails", "BIAB nails (builder gel)", "Kuku BIAB (builder gel)", "BIAB nails (builder gel)", "Ногти BIAB (билдер-гель)", "BIAB ጥፍር (ቢልደር ጄል)"],
  ["اظافر السوفت جل", "Soft gel nails", "Kuku soft gel", "Soft gel nails", "Ногти Soft Gel", "ሶፍት ጄል ጥፍር"],
  ["جل اكستنشن", "Gel extensions", "Ekstensi kuku gel", "Gel extension ng kuko", "Наращивание ногтей гелем", "ጄል ኤክስቴንሽን (ጥፍር)"],
  ["اكستنشن هارد جل", "Hard gel extensions", "Ekstensi kuku hard gel", "Hard gel extension ng kuko", "Наращивание ногтей твёрдым гелем", "ሃርድ ጄል ኤክስቴንሽን (ጥፍር)"],
  ["إزاله الجل", "Gel removal", "Penghapusan gel", "Pagtanggal ng gel", "Снятие геля", "ጄል ማስወገድ"],
  ["التنظيف الروسي للأظافر", "Russian nail cleaning", "Pembersihan kuku ala Rusia", "Russian na paglilinis ng kuko", "Русский маникюр (чистка)", "የሩሲያ ዓይነት የጥፍር ማጽዳት"],
  ["Signature Nails | أظافرك المميزه", "Signature Nails", "Signature Nails (kuku istimewa)", "Signature Nails", "Signature Nails (фирменный дизайн ногтей)", "Signature Nails (ልዩ ጥፍር)"],
  // Colour and nail art
  ["إضافة لون عادي", "Add regular nail polish", "Tambah kutek biasa", "Dagdag na regular nail polish", "Дополнительно: обычный лак", "ተጨማሪ መደበኛ የጥፍር ቀለም"],
  ["إضافه لون مناكير ماركه o.p.i", "Add OPI nail polish", "Tambah kutek merek OPI", "Dagdag na OPI nail polish", "Дополнительно: лак OPI", "ተጨማሪ የOPI የጥፍር ቀለም"],
  ["لون جل", "Gel polish", "Kutek gel", "Gel polish", "Гель-лак", "ጄል የጥፍር ቀለም"],
  ["لون جل للأرجل", "Gel polish (feet)", "Kutek gel (kaki)", "Gel polish (paa)", "Гель-лак (ноги)", "ጄል የጥፍር ቀለም (እግር)"],
  ["لون جل فرنسي", "French gel polish", "Kutek gel French", "French gel polish", "Гель-лак «френч»", "ፍሬንች ጄል የጥፍር ቀለም"],
  ["لون جل اومبريه", "Ombré gel polish", "Kutek gel ombre", "Ombre gel polish", "Гель-лак «омбре»", "ኦምብሬ ጄል የጥፍር ቀለም"],
  ["لون فرنسي يد", "French polish (hands)", "Kutek French (tangan)", "French polish (kamay)", "Френч (руки)", "ፍሬንች የጥፍር ቀለም (እጅ)"],
  ["لون فرنسي ارجل", "French polish (feet)", "Kutek French (kaki)", "French polish (paa)", "Френч (ноги)", "ፍሬንች የጥፍር ቀለም (እግር)"],
  ["لون فرنسي مع آرت", "French polish with nail art", "Kutek French dengan nail art", "French polish na may nail art", "Френч с дизайном", "ፍሬንች የጥፍር ቀለም ከጥፍር ጥበብ ጋር"],
  ["لون فرنسي مع كروم", "French polish with chrome", "Kutek French dengan chrome", "French polish na may chrome", "Френч с хромом", "ፍሬንች የጥፍር ቀለም ከክሮም ጋር"],
  ["كروم", "Chrome", "Chrome", "Chrome", "Хром", "ክሮም"],
  ["آرت لون مناكير", "Nail art with polish", "Nail art dengan kutek", "Nail art na may polish", "Дизайн ногтей лаком", "የጥፍር ጥበብ በቀለም"],
  ["آرت مناكير اظافر", "Nail art", "Nail art", "Nail art", "Дизайн ногтей", "የጥፍር ጥበብ"],
  ["آرت للأظفر الواحد", "Nail art (per nail)", "Nail art (per kuku)", "Nail art (bawat kuko)", "Дизайн (за один ноготь)", "የጥፍር ጥበብ (ለአንድ ጥፍር)"],
  ["اضافة ستيكر اظافر", "Add nail stickers", "Tambah stiker kuku", "Dagdag na nail sticker", "Дополнительно: наклейки на ногти", "ተጨማሪ የጥፍር ስቲከር"],
  ["ستيكر اظافر", "Nail stickers", "Stiker kuku", "Nail sticker", "Наклейки на ногти", "የጥፍር ስቲከር"],
  ["ستيكر", "Stickers", "Stiker", "Sticker", "Наклейки", "ስቲከር"],
  ["برافين اليد", "Paraffin (hands)", "Parafin (tangan)", "Paraffin (kamay)", "Парафин (руки)", "ፓራፊን (እጅ)"],
  ["برافين الأرجل", "Paraffin (feet)", "Parafin (kaki)", "Paraffin (paa)", "Парафин (ноги)", "ፓራፊን (እግር)"],
  // Massage
  ["مساج علاجى احجار Hot Stone Therapeutic Massage", "Hot stone therapeutic massage", "Pijat terapi batu panas", "Hot stone therapeutic massage", "Лечебный массаж горячими камнями", "የሕክምና ማሳጅ በሙቅ ድንጋይ"],
  ["مساج إسترخاء أحجار 60 د", "Hot stone relaxation massage, 60 min", "Pijat relaksasi batu panas 60 menit", "Hot stone relaxation massage, 60 minuto", "Расслабляющий массаж горячими камнями, 60 мин", "የመዝናኛ ማሳጅ በሙቅ ድንጋይ፣ 60 ደቂቃ"],
  ["مساج إسترخاء أحجار 40 د", "Hot stone relaxation massage, 40 min", "Pijat relaksasi batu panas 40 menit", "Hot stone relaxation massage, 40 minuto", "Расслабляющий массаж горячими камнями, 40 мин", "የመዝናኛ ማሳጅ በሙቅ ድንጋይ፣ 40 ደቂቃ"],
  ["مساج مكس", "Mix massage", "Pijat mix", "Mix massage", "Комбинированный массаж", "ሚክስ ማሳጅ"],
  ["مساج vip", "VIP massage", "Pijat VIP", "VIP massage", "VIP массаж", "VIP ማሳጅ"],
  ["مساج سبيشال Special Massage", "Special massage", "Pijat spesial", "Special massage", "Специальный массаж", "ስፔሻል ማሳጅ"],
  ["مساج سقنتشر 3 فـ 1", "Signature massage 3-in-1", "Pijat Signature 3-in-1", "Signature massage 3-in-1", "Фирменный массаж «3 в 1»", "ሲግኔቸር ማሳጅ 3 በ 1"],
  ["مساج التصريف اللمفاوي", "Lymphatic drainage massage", "Pijat drainase limfatik", "Lymphatic drainage massage", "Лимфодренажный массаж", "የሊምፋቲክ ድሬይኔጅ ማሳጅ"],
  ["مساج لمفاوي للجسم 40 دقيقة", "Lymphatic body massage, 40 min", "Pijat limfatik tubuh 40 menit", "Lymphatic massage sa katawan, 40 minuto", "Лимфатический массаж тела, 40 мин", "የሰውነት ሊምፋቲክ ማሳጅ፣ 40 ደቂቃ"],
  ["المساج اللمفاوي للوجه", "Lymphatic face massage", "Pijat limfatik wajah", "Lymphatic massage sa mukha", "Лимфатический массаж лица", "የፊት ሊምፋቲክ ማሳጅ"],
  ["مساج الخلعه", "Khal'a massage", "Pijat Khal'a", "Khal'a massage", "Массаж «Халь'а»", "የኸልዓ (Khal'a) ማሳጅ"],
  ["مساج اخشاب (للسيلوليت )60د", "Wood therapy massage (cellulite), 60 min", "Pijat kayu (selulit) 60 menit", "Wood therapy massage (cellulite), 60 minuto", "Массаж деревом (от целлюлита), 60 мин", "የእንጨት ማሳጅ (ለሴሉላይት)፣ 60 ደቂቃ"],
  ["مساج اخشاب (للسيلوليت )40د", "Wood therapy massage (cellulite), 40 min", "Pijat kayu (selulit) 40 menit", "Wood therapy massage (cellulite), 40 minuto", "Массаж деревом (от целлюлита), 40 мин", "የእንጨት ማሳጅ (ለሴሉላይት)፣ 40 ደቂቃ"],
  ["مساج رفع الارحام", "Womb-lifting massage", "Pijat angkat rahim", "Womb-lifting massage (hilot sa matris)", "Массаж для поднятия матки", "የማህፀን ማንሳት ማሳጅ"],
  ["مساج كاسات الهوى 60د", "Cupping massage, 60 min", "Pijat bekam (cupping) 60 menit", "Cupping massage (ventosa), 60 minuto", "Баночный массаж, 60 мин", "የዋግምት (ካፒንግ) ማሳጅ፣ 60 ደቂቃ"],
  ["مساج تفريغ هواء الرأس", "Head massage (air release)", "Pijat kepala (mengeluarkan angin)", "Masahe sa ulo (pagpapalabas ng hangin)", "Массаж головы", "የራስ ማሳጅ (አየር ማስወጣት)"],
  ["مساج الحامل 60 د", "Pregnancy massage, 60 min", "Pijat ibu hamil 60 menit", "Masahe para sa buntis, 60 minuto", "Массаж для беременных, 60 мин", "የነፍሰ ጡር ማሳጅ፣ 60 ደቂቃ"],
  ["مساج الحامل 40 د", "Pregnancy massage, 40 min", "Pijat ibu hamil 40 menit", "Masahe para sa buntis, 40 minuto", "Массаж для беременных, 40 мин", "የነፍሰ ጡር ማሳጅ፣ 40 ደቂቃ"],
  ["مساج النفاس", "Postpartum massage", "Pijat nifas (pasca melahirkan)", "Postpartum massage (bagong panganak)", "Послеродовой массаж", "ከወሊድ በኋላ ማሳጅ"],
  ["مساج الكتف والرقبه", "Shoulder & neck massage", "Pijat bahu & leher", "Masahe sa balikat at leeg", "Массаж плеч и шеи", "የትከሻ እና የአንገት ማሳጅ"],
  ["مساج الظهر", "Back massage", "Pijat punggung", "Masahe sa likod", "Массаж спины", "የጀርባ ማሳጅ"],
  ["مساج لليد والأرجل", "Hand & leg massage", "Pijat tangan & kaki", "Masahe sa kamay at binti", "Массаж рук и ног", "የእጅ እና የእግር ማሳጅ"],
  ["مساج الأقدام Foot Massage", "Foot massage", "Pijat kaki", "Masahe sa paa", "Массаж стоп", "የእግር ማሳጅ"],
  ["مساج الريفلوكسولوجي Reflexology Massage", "Reflexology massage", "Pijat refleksi", "Reflexology massage", "Рефлексотерапия", "ሪፍሌክሶሎጂ ማሳጅ"],
  ["مساج الاطفال Kids Massage", "Kids' massage", "Pijat anak", "Masahe para sa bata", "Детский массаж", "የልጆች ማሳጅ"],
  ["المساج التايلندي Thai Massage", "Thai massage", "Pijat Thailand", "Thai massage", "Тайский массаж", "የታይላንድ ማሳጅ"],
  ["مساج البقشه التايلنديه", "Thai herbal compress massage", "Pijat kompres herbal Thailand", "Thai herbal compress massage", "Тайский массаж травяными мешочками", "የታይላንድ የዕፅዋት ከረጢት ማሳጅ"],
  // Moroccan bath
  ["حمام مغربي عادي", "Regular Moroccan bath", "Mandi Maroko biasa", "Regular na Moroccan bath", "Марокканская баня (обычная)", "መደበኛ የሞሮኮ መታጠቢያ"],
  ["حمام مغربي ملكي", "Royal Moroccan bath", "Mandi Maroko Royal", "Royal Moroccan bath", "Марокканская баня «Королевская»", "ሮያል የሞሮኮ መታጠቢያ"],
  ["حمام مغربي بالأعشاب", "Herbal Moroccan bath", "Mandi Maroko dengan herbal", "Herbal na Moroccan bath", "Марокканская баня с травами", "የሞሮኮ መታጠቢያ በዕፅዋት"],
  ["حمام السلطانه", "Sultana bath", "Mandi Sultana", "Sultana bath", "Баня «Султана»", "የሱልጣና መታጠቢያ"],
  ["ميني مغربي وبديكير ومناكير", "Mini Moroccan bath, pedicure & manicure", "Mini mandi Maroko, pedikur & manikur", "Mini Moroccan bath, pedicure at manicure", "Мини марокканская баня, педикюр и маникюр", "ሚኒ የሞሮኮ መታጠቢያ፣ ፔዲኪዩር እና ማኒኪዩር"],
  // Brows and face hair
  ["حف حواجب بالخيط", "Eyebrow threading", "Rapikan alis dengan benang", "Eyebrow threading (sinulid)", "Коррекция бровей нитью", "ቅንድብ በክር ማስተካከል"],
  ["حف الحواجب مع الصبغه", "Eyebrow shaping with tint", "Rapikan alis dengan pewarnaan", "Pag-aayos ng kilay na may tina", "Коррекция бровей с окрашиванием", "ቅንድብ ማስተካከል ከቀለም ጋር"],
  ["تنظيف الحواجب بالفيت", "Eyebrow clean-up with Veet", "Bersihkan alis dengan Veet", "Paglilinis ng kilay gamit ang Veet", "Чистка бровей кремом Veet", "ቅንድብ በVeet ማጽዳት"],
  ["حف حواجب بالفيت", "Eyebrow hair removal with Veet", "Rapikan alis dengan Veet", "Pagtanggal ng buhok sa kilay gamit ang Veet", "Коррекция бровей кремом Veet", "ቅንድብ በVeet ማስተካከል"],
  ["تشقير الحواجب", "Eyebrow bleaching", "Bleaching alis", "Pag-bleach ng kilay", "Осветление бровей", "ቅንድብ ማንጣት (ብሊች)"],
  ["تشقير وصبغة", "Bleaching & tinting", "Bleaching & pewarnaan", "Bleach at tina", "Осветление и окрашивание", "ማንጣት (ብሊች) እና ማቅለም"],
  ["صبغه حواجب", "Eyebrow tint", "Pewarnaan alis", "Pagtina ng kilay", "Окрашивание бровей", "ቅንድብ ማቅለም"],
  ["صبغة الحواجب", "Eyebrow tint", "Pewarnaan alis", "Pagtina ng kilay", "Окрашивание бровей", "ቅንድብ ማቅለም"],
  ["حف الوجه كامل", "Full face hair removal", "Hilangkan bulu seluruh wajah", "Pagtanggal ng buhok sa buong mukha", "Удаление волос на всём лице", "የሙሉ ፊት ፀጉር ማስወገድ"],
  ["حف وجه بالفيت", "Face hair removal with Veet", "Hilangkan bulu wajah dengan Veet", "Pagtanggal ng buhok sa mukha gamit ang Veet", "Удаление волос на лице кремом Veet", "የፊት ፀጉር በVeet ማስወገድ"],
  ["حف شنب", "Upper lip hair removal", "Hilangkan bulu kumis", "Pagtanggal ng bigote (upper lip)", "Удаление усиков", "የላይኛው ከንፈር ፀጉር ማስወገድ"],
  ["حف شنب بالفيت", "Upper lip hair removal with Veet", "Hilangkan bulu kumis dengan Veet", "Pagtanggal ng bigote (upper lip) gamit ang Veet", "Удаление усиков кремом Veet", "የላይኛው ከንፈር ፀጉር በVeet ማስወገድ"],
  // Waxing and body
  ["واكس الجسم كامل", "Full body wax", "Wax seluruh tubuh", "Full body wax", "Восковая депиляция всего тела", "የሙሉ ሰውነት ዋክስ"],
  ["واكس اليد والأرجل مع منطقة الإبط", "Arm, leg & underarm wax", "Wax tangan, kaki & ketiak", "Wax sa braso, binti at kilikili", "Воск: руки, ноги и подмышки", "የእጅ፣ የእግር እና የብብት ዋክስ"],
  ["واكس اليد والابط", "Arm & underarm wax", "Wax tangan & ketiak", "Wax sa braso at kilikili", "Воск: руки и подмышки", "የእጅ እና የብብት ዋክስ"],
  ["واكس منطة اليدين فقط مع الإبط", "Arms-only & underarm wax", "Wax hanya tangan & ketiak", "Wax sa braso lang at kilikili", "Воск: только руки и подмышки", "የእጅ ብቻ እና የብብት ዋክስ"],
  ["واكس ابط", "Underarm wax", "Wax ketiak", "Wax sa kilikili", "Воск: подмышки", "የብብት ዋክስ"],
  ["واكس الظهر", "Back wax", "Wax punggung", "Wax sa likod", "Воск: спина", "የጀርባ ዋክስ"],
  ["واكس منطقة الظهر", "Back wax", "Wax punggung", "Wax sa likod", "Воск: спина", "የጀርባ ዋክስ"],
  ["واكس الرقبة", "Neck wax", "Wax leher", "Wax sa leeg", "Воск: шея", "የአንገት ዋክስ"],
  ["واكس البطن", "Stomach wax", "Wax perut", "Wax sa tiyan", "Воск: живот", "የሆድ ዋክስ"],
  ["تشقير الظهر", "Back bleaching", "Bleaching punggung", "Pag-bleach ng balahibo sa likod", "Осветление волос на спине", "የጀርባ ፀጉር ማንጣት (ብሊች)"],
  // Facials
  ["تنظيف بشرة – هارموني فايس (Harmony Face)", "Facial – Harmony Face", "Facial – Harmony Face", "Facial – Harmony Face", "Чистка лица – Harmony Face", "የፊት ማጽዳት – Harmony Face"],
  ["تنظيف بشره – بيرفكت غلو (Perfect Glow)", "Facial – Perfect Glow", "Facial – Perfect Glow", "Facial – Perfect Glow", "Чистка лица – Perfect Glow", "የፊት ማጽዳት – Perfect Glow"],
  ["تنظيف بشره – ريتش نوتشر (Rich Nature)", "Facial – Rich Nature", "Facial – Rich Nature", "Facial – Rich Nature", "Чистка лица – Rich Nature", "የፊት ማጽዳት – Rich Nature"],
  ["باقة تنظيف بشرة – أكتيف بالانس", "Facial package – Active Balance", "Paket facial – Active Balance", "Facial package – Active Balance", "Пакет «чистка лица» – Active Balance", "የፊት ማጽዳት ፓኬጅ – Active Balance"],
  // Hair
  ["ديتوكس مع فحص للفروه دهنية", "Scalp detox with check (oily scalp)", "Detoks kulit kepala + pemeriksaan (berminyak)", "Scalp detox na may check (oily na anit)", "Детокс с диагностикой (жирная кожа головы)", "ዲቶክስ ከራስ ቆዳ ምርመራ ጋር (ቅባታማ)"],
  ["ديتوكس مع فحص للفروه الحساسة", "Scalp detox with check (sensitive scalp)", "Detoks kulit kepala + pemeriksaan (sensitif)", "Scalp detox na may check (sensitive na anit)", "Детокс с диагностикой (чувствительная кожа головы)", "ዲቶክስ ከራስ ቆዳ ምርመራ ጋር (ስሜታዊ)"],
  ["ديتوكس مع فحص لتنشيط البصيلة", "Scalp detox with check (follicle stimulation)", "Detoks kulit kepala + pemeriksaan (stimulasi folikel)", "Scalp detox na may check (pampasigla ng follicle)", "Детокс с диагностикой (стимуляция луковиц)", "ዲቶክስ ከራስ ቆዳ ምርመራ ጋር (የፀጉር ሥር ማነቃቂያ)"],
  ["ديتوكس عميق وفحص فروه", "Deep detox & scalp check", "Detoks mendalam & pemeriksaan kulit kepala", "Deep detox at scalp check", "Глубокий детокс и диагностика кожи головы", "ጥልቅ ዲቶክስ እና የራስ ቆዳ ምርመራ"],
  ["تريتمنت لترطيب (للشعر الجاف والباهت) كلاسيكي", "Classic moisturising treatment (dry, dull hair)", "Perawatan pelembap klasik (rambut kering & kusam)", "Classic moisturizing treatment (tuyo at maputlang buhok)", "Классическое увлажнение (сухие, тусклые волосы)", "ክላሲክ የእርጥበት ትሪትመንት (ለደረቅ ፀጉር)"],
  ["تريتمنت الترطيب العميق (للشعر الجاف والباهت) العميق", "Deep moisturising treatment (dry, dull hair)", "Perawatan pelembap mendalam (rambut kering & kusam)", "Deep moisturizing treatment (tuyo at maputlang buhok)", "Глубокое увлажнение (сухие, тусклые волосы)", "ጥልቅ የእርጥበት ትሪትመንት (ለደረቅ ፀጉር)"],
  ["ترميم الروابط (للمصبوغ والتالف) كلاسيكي", "Classic bond repair (coloured, damaged hair)", "Perbaikan ikatan rambut klasik (diwarnai & rusak)", "Classic bond repair (may kulay at sirang buhok)", "Классическое восстановление связей (окрашенные волосы)", "ክላሲክ የፀጉር ጥገና (ለተቀባ እና ለተጎዳ ፀጉር)"],
  ["تنظيف الشعر مع الترطيب (مع الحمام المغربي)", "Hair wash with moisturising (with the Moroccan bath)", "Cuci rambut dengan pelembap (bersama mandi Maroko)", "Paglinis ng buhok na may moisturizing (kasama ng Moroccan bath)", "Мытьё волос с увлажнением (с марокканской баней)", "ፀጉር ማጠብ ከእርጥበት ጋር (ከሞሮኮ መታጠቢያ ጋር)"],
  ["استشوار الشعر S (شعر قصير )", "Blow-dry S (short hair)", "Blow S (rambut pendek)", "Blow-dry S (maikling buhok)", "Укладка феном S (короткие волосы)", "ፀጉር በፎን S (አጭር ፀጉር)"],
  ["استشوار الشعر M (شعر وسط )", "Blow-dry M (medium hair)", "Blow M (rambut sedang)", "Blow-dry M (katamtamang buhok)", "Укладка феном M (средние волосы)", "ፀጉር በፎን M (መካከለኛ ፀጉር)"],
  ["استشوار الشعر L (شعر طويل )", "Blow-dry L (long hair)", "Blow L (rambut panjang)", "Blow-dry L (mahabang buhok)", "Укладка феном L (длинные волосы)", "ፀጉር በፎን L (ረጅም ፀጉር)"],
  ["استشوار فوليوم", "Volume blow-dry", "Blow volume", "Volume blow-dry", "Укладка феном с объёмом", "ቮልዩም ፀጉር በፎን"],
  ["وسط فوليوم", "Volume blow-dry (medium hair)", "Blow volume (rambut sedang)", "Volume blow-dry (katamtamang buhok)", "Укладка с объёмом (средние волосы)", "ቮልዩም (መካከለኛ ፀጉር)"],
  ["طويل فوليوم", "Volume blow-dry (long hair)", "Blow volume (rambut panjang)", "Volume blow-dry (mahabang buhok)", "Укладка с объёмом (длинные волосы)", "ቮልዩም (ረጅም ፀጉር)"],
  ["فير شعر كامل مع الاستشوار S", "Full hair ironing with blow-dry S", "Catok seluruh rambut + blow S", "Full hair iron na may blow-dry S", "Укладка щипцами с феном S", "ሙሉ ፀጉር በፌር ከፎን ጋር S"],
  ["فير شعر كامل مع الاستشوار M", "Full hair ironing with blow-dry M", "Catok seluruh rambut + blow M", "Full hair iron na may blow-dry M", "Укладка щипцами с феном M", "ሙሉ ፀጉር በፌር ከፎን ጋር M"],
  ["فير شعر كامل مع الاستشوار L", "Full hair ironing with blow-dry L", "Catok seluruh rambut + blow L", "Full hair iron na may blow-dry L", "Укладка щипцами с феном L", "ሙሉ ፀጉር በፌር ከፎን ጋር L"],
  ["لف اطراف بالسراميك", "Curling the ends (ceramic iron)", "Keriting ujung rambut (catok keramik)", "Pagkulot ng dulo ng buhok (ceramic)", "Завивка кончиков (керамика)", "የፀጉር ጫፍ መጠቅለል (ሴራሚክ)"],
  ["تركيب اكستنشن حبات كلبسات", "Hair extensions (clip-in pieces)", "Pasang hair extension (klip)", "Paglalagay ng hair extension (clip-in)", "Наращивание волос (на клипсах)", "የፀጉር ኤክስቴንሽን መግጠም (ክሊፕ)"],
  ["قص الشعر( اطراف الشعر )", "Haircut (trim ends)", "Potong rambut (ujung rambut)", "Gupit (dulo ng buhok)", "Стрижка (кончики)", "ፀጉር መቁረጥ (ጫፍ)"],
  ["قص الشعر( غرة )", "Haircut (fringe)", "Potong rambut (poni)", "Gupit (bangs)", "Стрижка (чёлка)", "ፀጉር መቁረጥ (የግንባር ፀጉር)"],
  ["قص الشعر( ستايل )", "Haircut (style)", "Potong rambut (gaya)", "Gupit (style)", "Стрижка (модельная)", "ፀጉር መቁረጥ (ስታይል)"],
  ["قص الشعر مدرجات", "Layered haircut", "Potong rambut layer", "Layered na gupit", "Стрижка каскадом", "ደረጃ ያለው የፀጉር አቆራረጥ (ሌየር)"],
  ["قص للشعر المتوسط", "Haircut (medium hair)", "Potong rambut (sedang)", "Gupit (katamtamang buhok)", "Стрижка (средние волосы)", "ፀጉር መቁረጥ (መካከለኛ ፀጉር)"],
  ["قص للشعر الطويل", "Haircut (long hair)", "Potong rambut (panjang)", "Gupit (mahabang buhok)", "Стрижка (длинные волосы)", "ፀጉር መቁረጥ (ረጅም ፀጉር)"],
  ["قص أطفال", "Kids' haircut", "Potong rambut anak", "Gupit ng bata", "Детская стрижка", "የልጆች ፀጉር መቁረጥ"],
  // Packages and extras
  ["Beauty & Bliss | جمال واسترخاء", "Beauty & Bliss package", "Paket Beauty & Bliss", "Beauty & Bliss package", "Пакет Beauty & Bliss", "Beauty & Bliss ፓኬጅ"],
  ["Duo Escape | ملاذ لشخصين", "Duo Escape (for two people)", "Duo Escape (untuk dua orang)", "Duo Escape (para sa dalawang tao)", "Duo Escape (для двоих)", "Duo Escape (ለሁለት ሰዎች)"],
  ["Kiara Relax & Glow", "Kiara Relax & Glow", "Kiara Relax & Glow", "Kiara Relax & Glow", "Kiara Relax & Glow", "Kiara Relax & Glow"],
  ["باقة خدمتين", "Two-service package", "Paket dua layanan", "Package ng dalawang serbisyo", "Пакет из двух услуг", "የሁለት አገልግሎቶች ፓኬጅ"],
  ["بكج سبا وعنايه", "Spa & care package", "Paket spa & perawatan", "Spa at care package", "Пакет «спа и уход»", "የስፓ እና እንክብካቤ ፓኬጅ"],
  ["بكج كيارا المميز", "Kiara special package", "Paket istimewa Kiara", "Kiara special package", "Особый пакет Kiara", "የኪያራ ልዩ ፓኬጅ"],
  ["بكج عيد الميلاد", "Birthday package", "Paket ulang tahun", "Birthday package", "Пакет «День рождения»", "የልደት ፓኬጅ"],
  ["بكج النفاس", "Postpartum package", "Paket nifas (pasca melahirkan)", "Postpartum package (bagong panganak)", "Послеродовой пакет", "ከወሊድ በኋላ ፓኬጅ"],
  ["بكج العروس", "Bridal package", "Paket pengantin", "Bridal package", "Пакет для невесты", "የሙሽራ ፓኬጅ"],
  ["باقه الدوره الشهريه", "Menstrual comfort package", "Paket kenyamanan haid", "Package para sa buwanang dalaw", "Пакет «комфорт в дни цикла»", "የወር አበባ ጊዜ ፓኬጅ"],
  ["عرض 1+1 مجانا", "1+1 free offer", "Promo 1+1 gratis", "1+1 libre na promo", "Акция 1+1 бесплатно", "1+1 ነፃ ቅናሽ"],
  ["مشروب استرخاء", "Relaxing drink", "Minuman relaksasi", "Pampakalmang inumin", "Расслабляющий напиток", "የመዝናኛ መጠጥ"],
];

/** Fold the spelling differences Rekaz has for one and the same service. */
export function serviceNameKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}+]+/gu, "")
    .toLowerCase();
}

const BY_KEY = new Map<string, Row>(ROWS.map((row) => [serviceNameKey(row[0]), row]));

/** The service's name in her language, or null when it is not in the list. */
export function localServiceName(name: string, language: GlossaryLanguage): string | null {
  const row = BY_KEY.get(serviceNameKey(name));
  return row ? row[COLUMNS.indexOf(language) + 1] : null;
}

/** Text with no Arabic letters needs no translation out of Arabic. */
export function hasArabic(text: string): boolean {
  return /[\u0621-\u064A]/.test(text);
}

/**
 * Team names in Latin letters, for a reader who cannot read Arabic. A name
 * that is not here is left as the roster spells it.
 */
const LATIN_NAMES: Record<string, string> = Object.fromEntries(
  (
    [
      ["طه", "Taha"],
      ["احمد", "Ahmed"],
      ["محمود", "Mahmoud"],
      ["يحيى", "Yahya"],
      ["عبد الفتاح", "Abdel Fattah"],
      ["سعيد", "Saeed"],
      ["ياسر", "Yasser"],
      ["اياد", "Eyad"],
      ["مبارك", "Mubarak"],
      ["ناصر المصعبي", "Nasser Al-Mosabi"],
      ["ميرا", "Mira"],
      ["سيلا", "Sila"],
      ["روز", "Rose"],
      ["ايس", "Ais"],
      ["لاجيجي", "Gigi"],
      ["جي جي", "Gigi"],
      ["كوري", "Kori"],
      ["أنيسه", "Anisa"],
      ["ساره", "Sara"],
      ["وفاء", "Wafaa"],
    ] as const
  ).map(([arabic, latin]) => [serviceNameKey(arabic), latin]),
);

export function latinName(name: string): string {
  return LATIN_NAMES[serviceNameKey(name)] ?? name;
}
