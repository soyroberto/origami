(function (root, factory) {
    'use strict';

    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
        root.OrigamiEffectStyles.classic = factory();
    }
}(typeof window !== 'undefined' ? window : this, function () {
    'use strict';

    var CARD = 'effect-classic-card';
    var PHOTO = 'effect-classic-photo';
    var ENTERING = 'effect-classic-entering';
    var LEAVING = 'effect-classic-leaving';

    function create(context) {
        if (!context || !context.gallery || !context.gallery.classList) {
            throw new TypeError('Classic requires a gallery element.');
        }

        var ownedClasses = new Map();
        var destroyed = false;

        function addClass(element, name) {
            if (!element || !element.classList || element.classList.contains(name)) return;
            if (!ownedClasses.has(element)) ownedClasses.set(element, new Set());
            ownedClasses.get(element).add(name);
            element.classList.add(name);
        }

        function removeOwnedClass(element, name) {
            var classes = ownedClasses.get(element);
            if (!classes || !classes.has(name)) return;
            element.classList.remove(name);
            classes.delete(name);
        }

        function decorate(item) {
            if (!item) return;
            addClass(item.card, CARD);
            addClass(item.photo, PHOTO);
        }

        function release(element, classes) {
            classes.forEach(function (name) { element.classList.remove(name); });
            ownedClasses.delete(element);
        }

        function layout(items) {
            if (destroyed) return;
            (items || []).forEach(decorate);
        }

        function transition(change) {
            if (destroyed || !change) return;
            if (change.reduced) {
                settle(change.items || []);
                return;
            }
            if (!change.incoming || !change.outgoing || change.incoming === change.outgoing) return;

            decorate(change.outgoing);
            decorate(change.incoming);
            addClass(change.outgoing.card, LEAVING);
            addClass(change.incoming.card, ENTERING);
        }

        function settle(items) {
            if (destroyed) return;
            var current = new Set();
            (items || []).forEach(function (item) {
                if (!item) return;
                decorate(item);
                current.add(item.card);
                current.add(item.photo);
            });

            ownedClasses.forEach(function (classes, element) {
                removeOwnedClass(element, ENTERING);
                removeOwnedClass(element, LEAVING);
                // Release outgoing references after every cycle, not just on destroy.
                if (!current.has(element)) release(element, classes);
            });
        }

        function destroy() {
            if (destroyed) return;
            ownedClasses.forEach(function (classes, element) { release(element, classes); });
            destroyed = true;
        }

        return {
            maxVisible: 1,
            layout: layout,
            transition: transition,
            settle: settle,
            destroy: destroy
        };
    }

    return { create: create };
}));
