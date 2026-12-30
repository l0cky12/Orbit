"""Read-only, HWND-scoped Windows UI Automation. No page content or executable input."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import ExitStack, contextmanager
from uuid import UUID

ole = c.OleDLL("ole32")
arrays = c.OleDLL("oleaut32")
ptr = c.c_void_p
arrays.SafeArrayGetLBound.argtypes = arrays.SafeArrayGetUBound.argtypes = [ptr, w.UINT, c.POINTER(w.LONG)]
arrays.SafeArrayGetElement.argtypes = [ptr, c.POINTER(w.LONG), ptr]
arrays.SafeArrayDestroy.argtypes = [ptr]


class Variant(c.Structure):
    # Win64 VARIANT, limited to VT_I4 and VT_BOOL.
    _fields_ = [("vt", w.WORD), ("reserved", w.WORD * 3), ("value", c.c_long), ("pad", c.c_byte * 12)]


def method(obj, index, *types):
    table = c.cast(obj, c.POINTER(c.POINTER(ptr))).contents
    return c.WINFUNCTYPE(c.HRESULT, ptr, *types)(table[index])


@contextmanager
def automation():
    """Yield IUIAutomation and a caller that releases every element it returns."""
    with ExitStack() as cleanup:
        ole.CoInitializeEx(None, 0)
        cleanup.callback(c.windll.ole32.CoUninitialize)

        def owned(value):
            if value.value:
                cleanup.callback(method(value, 2), value)  # IUnknown::Release
            return value

        def get(obj, index, *args):
            result = ptr()
            method(obj, index, *(type(a) for a in args), c.POINTER(ptr))(obj, *args, c.byref(result))
            return owned(result)

        def guid(value):
            return (c.c_byte * 16).from_buffer_copy(UUID(value).bytes_le)

        client = ptr()
        ole.CoCreateInstance(guid("ff48dba4-60ef-4201-aa87-54103eef594e"), None, 1,
                             guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), c.byref(client))
        yield owned(client), get


def runtime_id(element):
    with ExitStack() as cleanup:
        array = ptr()
        method(element, 4, c.POINTER(ptr))(element, c.byref(array))
        if not array.value:
            raise RuntimeError("No stable control identity.")
        cleanup.callback(arrays.SafeArrayDestroy, array)
        low, high = w.LONG(), w.LONG()
        arrays.SafeArrayGetLBound(array, 1, c.byref(low))
        arrays.SafeArrayGetUBound(array, 1, c.byref(high))
        if not 0 <= high.value - low.value < 128:
            raise RuntimeError("Invalid control identity.")
        result = []
        for i in range(low.value, high.value + 1):
            value = c.c_int()
            arrays.SafeArrayGetElement(array, c.byref(w.LONG(i)), c.byref(value))
            result.append(value.value)
        return tuple(result)


def selected_tab(hwnd):
    """Return the runtime ID of the tab the browser shows, never its label. Fail closed if inaccessible.

    A page can have tabs of its own, such as "For you" on a timeline, and Chromium lists them before the
    tab strip. The search never enters a page, which also keeps it quick on a long one."""
    with automation() as (client, get):
        # IUIAutomation::ElementFromHandle, CreateTrueCondition, CreatePropertyCondition, CreateAndCondition.
        root = get(client, 6, w.HWND(hwnd))
        everything = get(client, 21)
        tab = get(client, 23, c.c_int(30003), Variant(vt=3, value=50019))
        selected = get(client, 23, c.c_int(30079), Variant(vt=11, value=-1))
        condition = get(client, 25, tab, selected)

        def search(element):
            # IUIAutomationElement::FindFirst and FindAll(TreeScope_Children).
            found = get(element, 5, c.c_int(2), condition)
            if found.value:
                return found
            children = get(element, 6, c.c_int(2), everything)
            count = c.c_int()
            method(children, 3, c.POINTER(c.c_int))(children, c.byref(count))
            for i in range(count.value):
                child = get(children, 4, c.c_int(i))
                kind, window = c.c_int(), ptr()
                method(child, 21, c.POINTER(c.c_int))(child, c.byref(kind))
                method(child, 36, c.POINTER(ptr))(child, c.byref(window))
                if kind.value == 50030 or window.value not in (None, hwnd):  # a document or a page's own window
                    continue
                found = search(child)
                if found:
                    return found
            return None

        item = search(root) if root.value else None
        if not item:
            raise RuntimeError("Cannot identify the selected tab. No input sent.")
        return runtime_id(item)


def focused_control():
    """Return the runtime ID of the control with the keyboard, or None. Never its name or text."""
    try:
        with automation() as (client, get):
            element = get(client, 8)  # IUIAutomation::GetFocusedElement
            return runtime_id(element) if element.value else None
    except (OSError, RuntimeError):
        return None
