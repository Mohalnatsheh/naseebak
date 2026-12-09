/// «ابدأ نصيبك» (switch first_visit_flow): the rules of the guided first visit, free of widgets so they are tested on
/// their own. The website's src/lib/first-visit.ts and src/components/onboarding/first-visit-flow.tsx.
library;

import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/localization/arabic_count.dart';
import '../discovery/suggestion_models.dart';
import '../home/gendered_copy.dart';

/// The route of the guided first visit (full screen, over nothing)
const firstVisitPath = '/start';

/// Set by the setup right before its last save when the switch is on: the router then leaves the setup for
/// [firstVisitPath] instead of home. In memory only, so a member who finished the setup earlier (or whose app restarts
/// meanwhile) never sees it. The flow clears it as it opens.
class FirstVisitPending extends Notifier<bool> {
  @override
  bool build() => false;

  void set(bool v) => state = v;
}

final firstVisitPendingProvider = NotifierProvider<FirstVisitPending, bool>(FirstVisitPending.new);

/// The cards of the flow: «مهتمون بك» first (a «مهتم» there is a match at once), then «جديدة»; shared cards only,
/// each id once (the first kept), then ordered by [firstVisitOrder].
List<FeedItem> firstVisitCards(List<FeedItem> interested, List<FeedItem> fresh) {
  final seen = <String>{};
  final all = [
    for (final i in [...interested, ...fresh])
      if (i.kind == FeedKind.mutual && seen.add(i.id)) i,
  ];
  return firstVisitOrder(all);
}

/// Someone who already said «مهتم» first, then people active recently (a non-empty `activity`), then the rest.
/// Stable inside each group, so the server's order stays.
List<FeedItem> firstVisitOrder(List<FeedItem> items) {
  int group(FeedItem i) => i.likedYou ? 0 : ((i.activity?.trim().isNotEmpty ?? false) ? 1 : 2);
  final indexed = [for (var n = 0; n < items.length; n++) (n, items[n])];
  indexed.sort((a, b) {
    final g = group(a.$2) - group(b.$2);
    return g != 0 ? g : a.$1 - b.$1;
  });
  return [for (final e in indexed) e.$2];
}

enum FirstVisitStep { intro, cards, notify }

/// The step on screen: the cards step turns into the notifications step once no card is left, or when the balance is
/// spent and the current card is not a free reply. [cards] null = still loading.
FirstVisitStep firstVisitView({
  required FirstVisitStep step,
  required List<FeedItem>? cards,
  required int balance,
  required bool freeReplyOn,
}) {
  if (step != FirstVisitStep.cards || cards == null) return step;
  if (cards.isEmpty) return FirstVisitStep.notify;
  final current = cards.first;
  final free = freeReplyOn && current.likedYou;
  return balance <= 0 && !free ? FirstVisitStep.notify : step;
}

/// Slide 3's title: «معك 3 أرصدة مجانية», or «كيف يعمل الرصيد» at 0
String freeCreditsTitle(int balance, {required bool viewerFemale}) {
  if (balance <= 0) return 'كيف يعمل الرصيد';
  final n = arabicCount(balance, one: 'رصيد واحد مجاني', two: 'رصيدان مجانيان', few: 'أرصدة مجانية', many: 'رصيداً مجانياً');
  return '${forViewer(viewerFemale, 'معك', 'معكِ')} $n';
}

/// Slide 3's text; the refund sentence only while unanswered «مهتم» are refunded
String creditsSlideText({required bool noRefund, required bool viewerFemale}) {
  String g(String m, String f) => forViewer(viewerFemale, m, f);
  return 'كل «مهتم» يستخدم رصيداً واحداً، و«لا» مجاني، والتوافق والمحادثة بعده مجانيان.'
      '${noRefund ? '' : ' ويعود الرصيد إذا انتهت مدة الاقتراح (7 أيام) دون ردّ من الطرف الآخر.'}'
      ' ${g('نعرض عليك أولاً من كانوا نشطين مؤخراً، ليصلك الرد أسرع.', 'نعرض عليكِ أولاً من كانوا نشطين مؤخراً، ليصلكِ الرد أسرع.')}';
}

/// The header chip on the cards step: «باقي رصيد واحد» / «باقي رصيدان» / «باقي 3 أرصدة» / «باقي 12 رصيداً»
String creditsLeftChip(int balance) =>
    'باقي ${arabicCount(math.max(0, balance), one: 'رصيد واحد', two: 'رصيدان', few: 'أرصدة', many: 'رصيداً')}';

/// The line above the card
String deckLine(FeedItem item, {required bool viewerFemale}) {
  String g(String m, String f) => forViewer(viewerFemale, m, f);
  if (item.likedYou) {
    return '${forPartner(viewerFemale, 'أبدى اهتمامه', 'أبدت اهتمامها')} '
        '${g('بك: «مهتم» منك يعني توافقاً فورياً', 'بكِ: «مهتم» منكِ يعني توافقاً فورياً')}';
  }
  return g('اقرأ الملف وقرّر: «مهتم» أو «لا»', 'اقرئي الملف وقرّري: «مهتم» أو «لا»');
}

/// The notifications step's title
String notifyTitle(int sent, {required bool viewerFemale}) =>
    // Not «خطوة أخيرة»: the notifications box under it says that (the website, 2026-12-07)
    sent > 0 ? forViewer(viewerFemale, 'أحسنت، بدأت رحلتك', 'أحسنتِ، بدأت رحلتكِ') : 'لا يفوتك أي توافق';

/// The notifications step's text, with how many «مهتم» were sent
String notifyText(int sent, {required bool viewerFemale}) {
  String g(String m, String f) => forViewer(viewerFemale, m, f);
  if (sent <= 0) {
    return g('فعّل الإشعارات لنُعلمك أول ما يصلك اقتراح جديد أو يبدي أحدهم اهتمامه بك.',
        'فعّلي الإشعارات لنُعلمكِ أول ما يصلكِ اقتراح جديد أو يبدي أحدهم اهتمامه بكِ.');
  }
  final people = sent == 1 ? 'شخص واحد' : (sent == 2 ? 'شخصين' : '$sent أشخاص');
  return g('أبديت اهتمامك بـ$people. فعّل الإشعارات لنُعلمك أول ما يصير توافق أو يصلك ردّ.',
      'أبديتِ اهتمامكِ بـ$people. فعّلي الإشعارات لنُعلمكِ أول ما يصير توافق أو يصلكِ ردّ.');
}

