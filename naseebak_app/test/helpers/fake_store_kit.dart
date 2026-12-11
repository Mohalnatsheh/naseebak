import 'dart:async';

import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:naseebak_app/features/store/apple_store.dart';

/// StoreKit stand-in: the test pushes purchases and reads what the store was asked to do
class FakeStoreKit implements StoreKitClient {
  final updates = StreamController<List<PurchaseDetails>>.broadcast();
  final completed = <PurchaseDetails>[];
  final bought = <({PurchaseParam param, bool consumable})>[];
  var restores = 0;

  /// Thrown by the next buy (e.g. StoreKit refusing it), then cleared
  Object? buyError;
  Map<String, ProductDetails> catalog = {};

  @override
  Stream<List<PurchaseDetails>> get purchaseStream => updates.stream;

  @override
  Future<ProductDetailsResponse> queryProductDetails(Set<String> ids) async =>
      ProductDetailsResponse(
        productDetails: [for (final id in ids) ?catalog[id]],
        notFoundIDs: ids.where((id) => !catalog.containsKey(id)).toList(),
      );

  @override
  Future<bool> buyConsumable({required PurchaseParam purchaseParam}) async {
    _throwBuyError();
    bought.add((param: purchaseParam, consumable: true));
    return true;
  }

  @override
  Future<bool> buyNonConsumable({required PurchaseParam purchaseParam}) async {
    _throwBuyError();
    bought.add((param: purchaseParam, consumable: false));
    return true;
  }

  void _throwBuyError() {
    final e = buyError;
    buyError = null;
    if (e != null) throw e;
  }

  @override
  Future<void> completePurchase(PurchaseDetails purchase) async =>
      completed.add(purchase);

  /// What StoreKit sends back on a restore
  void Function()? onRestore;

  @override
  Future<void> restorePurchases() async {
    restores++;
    onRestore?.call();
  }
}

/// An App Store product as StoreKit describes it
ProductDetails product(String id, {String price = '0.99 US\$', double rawPrice = 0.99}) => ProductDetails(
      id: id,
      title: id,
      description: '',
      price: price,
      rawPrice: rawPrice,
      currencyCode: 'USD',
    );
