import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/network/api_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common.dart';
import '../home/gendered_copy.dart';
import '../profile/guardian_form.dart' show GuardianSaved;
import 'suggestion_models.dart';

/// Errors the member fixes inside the «مهتم» sheet (the website's DIALOG_ERRORS)
const interestSheetErrorCodes = {'GUARDIAN_REQUIRED', 'CONSENT_REQUIRED', 'PREFERENCE_REQUIRED', 'DISABLED', 'NO_CREDITS'};

/// A 4xx on «مهتم» that nothing in the sheet can fix: the card closed meanwhile (answered, expired, blocked)
bool interestCardClosed(ApiException e) {
  final status = e.statusCode;
  if (status == null || status < 400 || status >= 500) return e.kind == ApiErrorKind.notFound;
  if (interestSheetErrorCodes.contains(e.code)) return false;
  return !const {
    ApiErrorKind.unauthorized,
    ApiErrorKind.deactivated,
    ApiErrorKind.suspended,
    ApiErrorKind.rateLimited,
    ApiErrorKind.noCredits,
  }.contains(e.kind);
}

/// What happens to the credit of a «مهتم» that never becomes a match (switch interest_refund, `noInterestRefund`).
/// The server does every refund; this only words it, the same in the sheet, the credits screen and «ابدأ نصيبك».
String interestRefundLine({required bool noRefund}) => noRefund
    ? 'لا يُسترجع الرصيد إن لم يكتمل التوافق. التوافق والطلبات والمحادثة بعده مجانية.'
    : 'يعود الرصيد إذا انتهت مدة الاقتراح دون ردّ من الطرف الآخر. التوافق والطلبات والمحادثة بعده مجانية.';

/// «مهتم» on a shared suggestion: choose how to get to know each other, then send.
/// Stays open (busy) until the server answers and shows fixable errors inside.
class InterestSheet extends StatefulWidget {
  const InterestSheet({
    super.key,
    required this.firstName,
    required this.chatAvailable,
    required this.creditOnInterest,
    required this.credits,
    required this.guardianConsented,
    required this.onSubmit,
    this.canRecharge = true,
    this.viewerFemale = false,
    this.onNoCredits,
    this.free = false,
    this.likedYou = false,
    this.closeOnNoCredits = false,
    this.noRefund = false,
    this.closeOnCardClosed = false,
  });

  final String firstName;
  final bool chatAvailable;
  final bool creditOnInterest;
  final int? credits;

  /// Payments shown in the app: offer «اشحن رصيدك» on NO_CREDITS
  final bool canRecharge;

  /// My guardian contact is saved and consent was already given (no checkbox needed)
  final bool guardianConsented;
  final Future<DecisionResult> Function(String introPreference, bool guardianConsent) onSubmit;
  final bool viewerFemale;

  /// NO_CREDITS: the stored balance is 0 now
  final VoidCallback? onNoCredits;

  /// A reply to someone who already said «مهتم» with free_interest_reply on: no credit is taken
  final bool free;

  /// The other side already said «مهتم»: sending makes the match at once
  final bool likedYou;

  /// The «مهتم» paywall applies (switch interest_paywall, a member who can buy): NO_CREDITS closes the sheet with the
  /// [ApiException] so the caller opens the «انتهى رصيدك» step, instead of an error line here
  final bool closeOnNoCredits;

  /// Switch interest_refund off (`noInterestRefund`): the credit line says it is not refunded
  final bool noRefund;

  /// Any 4xx the sheet cannot fix ([interestCardClosed]) closes it with the [ApiException], not only a 404 («ابدأ
  /// نصيبك» moves on to the next card)
  final bool closeOnCardClosed;

  /// A [DecisionResult] when sent, the [ApiException] when the card is gone (404: the sheet closes so the
  /// card can leave the list), null when dismissed.
  static Future<Object?> show(BuildContext context, InterestSheet sheet) {
    return showModalBottomSheet<Object>(
      context: context,
      // Over the tab bar: opened from a tab, inside the tab's own navigator, the sheet sat under the bar and «إلغاء»
      // was cut off behind it
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => sheet,
    );
  }

  @override
  State<InterestSheet> createState() => _InterestSheetState();
}

class _InterestSheetState extends State<InterestSheet> {
  late String? _pref = widget.chatAvailable ? null : 'FAMILY';
  bool _consent = false;

  /// Consent already given: from the start, or just now in the guardian form opened from GUARDIAN_REQUIRED (audit M5)
  late bool _guardianConsented = widget.guardianConsented;
  bool _busy = false;
  String? _error;
  String? _errorCode;

  /// The balance shown; 0 once the server answered NO_CREDITS
  late int? _credits = widget.credits;

  String _g(String m, String f) => forViewer(widget.viewerFemale, m, f);

  Future<void> _send() async {
    if (_pref == null) {
      setState(() => _error = 'يُرجى اختيار طريقة التعارف: محادثة أو تعارف عائلي');
      return;
    }
    if (_pref == 'FAMILY' && !_guardianConsented && !_consent) {
      setState(() => _error = 'يلزم موافقتك على مشاركة بيانات وليّ الأمر');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _errorCode = null;
    });
    try {
      final res = await widget.onSubmit(_pref!, _pref == 'FAMILY' ? (_guardianConsented || _consent) : false);
      if (mounted) Navigator.of(context).pop(res);
    } on ApiException catch (e) {
      if (!mounted) return;
      // Closed meanwhile (expired, the other side said «لا», blocked): nothing to fix here
      if (e.kind == ApiErrorKind.notFound || (widget.closeOnCardClosed && interestCardClosed(e))) {
        Navigator.of(context).pop(e);
        return;
      }
      final code = e.code ?? (e.kind == ApiErrorKind.noCredits ? 'NO_CREDITS' : null);
      if (code == 'NO_CREDITS') widget.onNoCredits?.call();
      if (code == 'NO_CREDITS' && widget.closeOnNoCredits) {
        Navigator.of(context).pop(e);
        return;
      }
      setState(() {
        if (code == 'NO_CREDITS') _credits = 0;
        _error = e.message;
        _errorCode = code;
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// A hint the sheet showed itself (no server code) goes once the member acts on it.
  void _clearHint() {
    if (_errorCode == null) _error = null;
  }

  void _pick(String pref) {
    _pref = pref;
    _clearHint();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    // The choices scroll; «إرسال «مهتم»» and «إلغاء» stay under them, in view on a short phone (360x640)
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Flexible(
            child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('${_g('مهتم', 'مهتمة')} بـ${widget.firstName}', style: theme.textTheme.titleLarge),
            const SizedBox(height: 6),
            Text(
              widget.likedYou
                  ? '${forPartner(widget.viewerFemale, 'أبدى اهتمامه', 'أبدت اهتمامها')} ${_g('بك', 'بكِ')}، فيتم التوافق '
                      'فور الإرسال ونبدأ بالطريقة التي ${_g('تختارها', 'تختارينها')}.'
                  : '${forPartner(widget.viewerFemale, 'إذا أبدى اهتمامه', 'إذا أبدت اهتمامها')} أيضاً، يتم التوافق ونبدأ '
                      'بالطريقة التي ${_g('تختارها', 'تختارينها')}.',
              style: theme.textTheme.bodyMedium?.copyWith(color: AppColors.muted),
            ),
            const SizedBox(height: 18),
            if (widget.chatAvailable)
              _Option(
                key: const Key('pref-chat'),
                selected: _pref == 'CHAT',
                icon: Icons.chat_bubble_outline_rounded,
                title: 'محادثة قصيرة داخل التطبيق',
                body: 'مراقبة ولمدة 14 يوماً، ويمكن الانتقال للتعارف العائلي لاحقاً.',
                onTap: _busy ? null : () => setState(() => _pick('CHAT')),
              ),
            if (widget.chatAvailable) const SizedBox(height: 10),
            _Option(
              key: const Key('pref-family'),
              selected: _pref == 'FAMILY',
              icon: Icons.family_restroom_rounded,
              title: 'تعارف عائلي',
              body: 'عند التوافق تتبادل العائلتان بيانات التواصل لوليّ الأمر.',
              onTap: _busy ? null : () => setState(() => _pick('FAMILY')),
            ),
            if (_pref == 'FAMILY' && !_guardianConsented) ...[
              const SizedBox(height: 12),
              CheckboxListTile(
                key: const Key('guardian-consent'),
                value: _consent,
                onChanged: _busy ? null : (v) => setState(() {
                  _consent = v ?? false;
                  _clearHint();
                }),
                controlAffinity: ListTileControlAffinity.leading,
                contentPadding: EdgeInsets.zero,
                title: const Text(
                  'أوافق على مشاركة اسم وليّ أمري ورقمه مع عائلة الطرف الآخر عند التوافق.',
                  style: AppText.labelRegular,
                ),
              ),
            ],
            if (widget.creditOnInterest && widget.free) ...[
              const SizedBox(height: 12),
              InfoBanner(
                key: const Key('free-reply-note'),
                tone: BannerTone.success,
                // The website's dialog: the free reply, then what stays free after it
                text: 'الرد بـ«مهتم» مجاني\n'
                    'لن يُخصم شيء من ${widget.viewerFemale ? 'رصيدكِ' : 'رصيدك'}، والتوافق والطلبات والمحادثة بعده مجانية.',
                icon: Icons.favorite_outline,
              ),
            ] else if (widget.creditOnInterest) ...[
              const SizedBox(height: 12),
              InfoBanner(
                key: const Key('interest-balance'),
                // The website's dialog: the cost with the balance (never split from its number), then the refund rule
                text: '«مهتم» يستخدم رصيداً واحداً'
                    '${_credits != null ? ' — ${widget.viewerFemale ? 'رصيدكِ' : 'رصيدك'}\u00A0$_credits' : ''}\n'
                    '${interestRefundLine(noRefund: widget.noRefund)}',
                icon: Icons.account_balance_wallet_outlined,
              ),
            ],
          ],
        ),
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 10, 20, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // The error and its way out sit above «إرسال», always in view (QA A-L04: «إضافة بيانات وليّ الأمر»
                  // was half hidden behind the send button at the end of the scrolling choices)
                  if (_error != null) ...[
                    InfoBanner(
                      key: const Key('interest-error'),
                      text: _error!,
                      tone: BannerTone.danger,
                      action: _errorAction(context),
                    ),
                    const SizedBox(height: 10),
                  ],
                  LoadingButton(key: const Key('send-interest'), label: 'إرسال «مهتم»', loading: _busy, onPressed: _send),
                  const SizedBox(height: 4),
                  TextButton(
                    key: const Key('interest-cancel'),
                    onPressed: _busy ? null : () => Navigator.of(context).pop(),
                    child: const Text('إلغاء'),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget? _errorAction(BuildContext context) {
    switch (_errorCode) {
      case 'NO_CREDITS':
        if (!widget.canRecharge) return null;
        return TextButton(
          onPressed: () {
            Navigator.of(context).pop();
            context.push('/credits');
          },
          child: Text(_g('اشحن رصيدك', 'اشحني رصيدك')),
        );
      case 'GUARDIAN_REQUIRED':
        // A gold-outline action (design review P2): the way on, not a link lost in the error text
        return OutlinedButton.icon(
          key: const Key('interest-add-guardian'),
          style: OutlinedButton.styleFrom(
            foregroundColor: AppColors.goldText,
            side: const BorderSide(color: AppColors.gold, width: 1.4),
            minimumSize: const Size(0, 44),
          ),
          icon: const Icon(Icons.family_restroom_rounded, size: 18),
          label: const Text('إضافة بيانات وليّ الأمر'),
          onPressed: () async {
            final saved = await context.push<GuardianSaved>('/profile/guardian');
            if (!mounted) return;
            setState(() {
              _error = null;
              _errorCode = null;
              // Agreed in the form: not asked again here
              if (saved == GuardianSaved.consented) {
                _guardianConsented = true;
                _consent = true;
              }
            });
          },
        );
      default:
        return null;
    }
  }
}

class _Option extends StatelessWidget {
  const _Option({super.key, required this.selected, required this.icon, required this.title, required this.body, this.onTap});
  final bool selected;
  final IconData icon;
  final String title;
  final String body;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: selected ? AppColors.navy.withValues(alpha: 0.06) : Colors.white,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: selected ? AppColors.navy : AppColors.line, width: selected ? 1.6 : 1),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(icon, color: selected ? AppColors.navy : AppColors.muted),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: AppText.body.copyWith(fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text(body, style: AppText.labelRegular.copyWith(color: AppColors.muted, height: 1.5)),
                  ],
                ),
              ),
              Icon(selected ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded,
                  color: selected ? AppColors.navy : AppColors.line),
            ],
          ),
        ),
      ),
    );
  }
}
