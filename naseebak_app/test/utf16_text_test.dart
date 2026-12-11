// Crashlytics: `Invalid argument(s): string is not well-formed UTF-16` while building a paragraph. Text from the API
// with half an emoji (a lone surrogate) is cleaned where it enters the app (`asString`).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:naseebak_app/core/network/json.dart';
import 'package:naseebak_app/features/chat/chat_bubble.dart';
import 'package:naseebak_app/features/chat/chat_models.dart';
import 'package:naseebak_app/shared/person.dart';

void main() {
  const smile = '😊'; // 😊
  final lonelyHigh = 'مرحبا ${smile.substring(0, 1)}'; // cut in the middle of the emoji
  final lonelyLow = '${smile.substring(1)}سارة';

  test('well-formed text is returned as it is (same instance)', () {
    const s = 'سارة 😊 قالت: «مرحبا»';
    expect(identical(wellFormedUtf16(s), s), isTrue);
    expect(wellFormedUtf16(''), '');
  });

  test('a lone high or low surrogate becomes U+FFFD, pairs stay', () {
    expect(wellFormedUtf16(lonelyHigh), 'مرحبا �');
    expect(wellFormedUtf16(lonelyLow), '�سارة');
    expect(wellFormedUtf16('$smile${smile.substring(0, 1)}$smile'), '$smile�$smile');
    expect(wellFormedUtf16('${smile.substring(1)}${smile.substring(0, 1)}'), '��');
  });

  test('API readers clean what they read', () {
    expect(asString(lonelyHigh), 'مرحبا �');
    expect(asStringOr(lonelyLow), '�سارة');
    expect(asStringList([lonelyHigh, 'ok']), ['مرحبا �', 'ok']);
    final p = PersonDetails.fromJson({'id': 'u1', 'firstName': lonelyLow, 'aboutMe': lonelyHigh});
    expect(p.firstName, '�سارة');
    expect(p.aboutMe, 'مرحبا �');
  });

  testWidgets('the cleaned text renders (the raw one is what crashed)', (tester) async {
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Text(asString(lonelyHigh)!))));
    expect(tester.takeException(), isNull);
    expect(find.text('مرحبا �'), findsOneWidget);
  });

  // Text that never went through the API (typed here: a keyboard can leave half an emoji in the box, Samsung)
  testWidgets('a chat bubble with half an emoji in its body renders', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: ChatBubble(message: ChatMessage(id: 'local-1', body: lonelyHigh, createdAt: DateTime(2026, 12, 12), mine: true)),
      ),
    ));
    expect(tester.takeException(), isNull);
    expect(find.text('مرحبا �'), findsOneWidget);
  });
}
