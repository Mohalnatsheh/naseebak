import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/config/env.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common.dart';
import 'apple_store.dart';

/// The website's Terms of Use and Privacy Policy, always the production site (App Store Guideline 3.1.2: a screen
/// selling a subscription links both)
final appleTermsUrl = Uri.parse('${Env.productionUrl}/terms');
final applePrivacyUrl = Uri.parse('${Env.productionUrl}/privacy');

const appleTermsLabel = 'شروط الاستخدام';
const applePrivacyLabel = 'سياسة الخصوصية';

/// «شروط الاستخدام · سياسة الخصوصية» under what the App Store sells (Pro plans, credit packs); each opens the
/// website page outside the app.
class AppleLegalLinks extends ConsumerWidget {
  const AppleLegalLinks({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    Future<void> open(Uri url) async {
      final ok = await ref.read(openExternalUrlProvider)(url);
      if (!ok && context.mounted) showSnack(context, 'تعذّر فتح الرابط');
    }

    final style = AppText.caption.copyWith(color: AppColors.muted, decoration: TextDecoration.underline);
    Widget link(Key key, String label, Uri url) => TextButton(
          key: key,
          style: TextButton.styleFrom(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            minimumSize: const Size(44, 44),
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          ),
          onPressed: () => open(url),
          child: Text(label, style: style),
        );

    return Wrap(
      key: const Key('apple-legal-links'),
      alignment: WrapAlignment.center,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        link(const Key('apple-terms'), appleTermsLabel, appleTermsUrl),
        Text('·', style: AppText.caption.copyWith(color: AppColors.muted)),
        link(const Key('apple-privacy'), applePrivacyLabel, applePrivacyUrl),
      ],
    );
  }
}
